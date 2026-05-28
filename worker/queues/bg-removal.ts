import { PrismaClient } from "@prisma/client";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";

import {
  transitionAsset,
} from "../../app/lib/drop-state/index";
import type { AssetPipelineStatus } from "../../app/lib/drop-state/index";
import { signGet } from "../../app/lib/r2/storage";
import { getSafetyAdapter, getBgRemovalAdapter } from "../../app/lib/ai/index";
import { MATTING_REVIEW_THRESHOLD } from "../../app/lib/ai/thresholds";
import { recordReject } from "../../app/lib/rate-limit/rejectRateLimiter";
import { logger } from "../../app/lib/logger";
import { enqueueClassify } from "../queues/index";
import type { BgRemovalJobData } from "../queues/index";
import { emit } from "../lib/events";
import { runWithJobLogger } from "../lib/jobLogger";
import { maybeCompleteDrop } from "../lib/maybeCompleteDrop";

const prisma = new PrismaClient();

const PAST_BG_REMOVAL: ReadonlyArray<AssetPipelineStatus> = [
  "BG_REMOVED",
  "CLASSIFYING",
  "CLASSIFIED",
  "BINDING_TO_SHOPIFY",
  "BOUND",
  "REJECTED",
  "FAILED",
];

export async function bgRemovalProcessor(
  job: Job<BgRemovalJobData>,
): Promise<{ assetId: string }> {
  return runWithJobLogger(job, "bg-removal", async () => {
    const { assetId, dropId, shopId } = job.data;

    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: assetId },
      include: {
        drop: { select: { id: true, shopId: true, variantSnapshot: true } },
      },
    });

    const shop = await prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { id: true, brandCanvasHex: true, brandCanvasR2Key: true },
    });

    const status = asset.pipelineStatus as AssetPipelineStatus;

    // Idempotent no-op if already past BG_REMOVAL or terminated.
    if (PAST_BG_REMOVAL.includes(status)) {
      return { assetId };
    }

    // Validate and persist the BG_REMOVAL_STARTED transition.
    if (status !== "BG_REMOVING") {
      const nextStatus = transitionAsset(asset, { kind: "BG_REMOVAL_STARTED" });
      await prisma.asset.update({
        where: { id: assetId },
        data: { pipelineStatus: nextStatus },
      });
    }

    emit({
      type: "asset.bg-removal.started",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
    });

    const rawUrl = await signGet(asset.r2KeyRaw);

    // Step 1: Safety classification.
    const safetyAdapter = await getSafetyAdapter();
    let safetyCost = 0;
    try {
      const safetyResult = await safetyAdapter.classify(rawUrl);
      safetyCost = safetyResult.costCents;

      if (!safetyResult.allowed) {
        const rejectedStatus = transitionAsset(
          { id: assetId, pipelineStatus: "BG_REMOVING" },
          { kind: "SAFETY_REJECTED" },
        );
        await prisma.$transaction(async (tx) => {
          await tx.asset.update({
            where: { id: assetId },
            data: {
              pipelineStatus: rejectedStatus,
              failureReason: safetyResult.reason ?? "safety_rejected",
              costCents: { increment: safetyCost },
            },
          });
          await maybeCompleteDrop(tx, dropId);
        });

        // Abuse guard (#54): a safety reject is free (#15 policy) but not
        // infinite. Bump the per-shop rolling reject counter so the upload
        // entry point can throttle a sustained flood. Increment ONLY here — not
        // on the safety-classification-failure catch (that's an infra error,
        // not a content reject) nor on the BG-removal / cap-exceeded / VLM paths
        // (those aren't safety rejects). A counter failure must never strand the
        // asset, which is already persisted REJECTED above — so swallow and log.
        try {
          await recordReject(shopId);
        } catch (err) {
          logger.warn(
            { err, shopId, assetId },
            "reject-rate-limit: failed to record reject; asset already REJECTED",
          );
        }

        emit({
          type: "asset.safety.rejected",
          shopId,
          dropId,
          assetId,
          attempt: job.attemptsMade,
          payload: { reason: safetyResult.reason },
        });

        return { assetId };
      }
    } catch {
      const failedStatus = transitionAsset(
        { id: assetId, pipelineStatus: "BG_REMOVING" },
        { kind: "PERMANENT_FAILURE" },
      );
      await prisma.$transaction(async (tx) => {
        await tx.asset.update({
          where: { id: assetId },
          data: {
            pipelineStatus: failedStatus,
            failureReason: "safety_classification_failed",
            costCents: { increment: safetyCost },
          },
        });
        await maybeCompleteDrop(tx, dropId);
      });

      emit({
        type: "asset.failed",
        shopId,
        dropId,
        assetId,
        attempt: job.attemptsMade,
        payload: { stage: "safety", reason: "safety_classification_failed" },
      });

      throw new UnrecoverableError("safety_classification_failed");
    }

    // Resolve BrandCanvas.
    const canvas = shop.brandCanvasR2Key
      ? { kind: "image" as const, imageR2Key: shop.brandCanvasR2Key }
      : { kind: "hex" as const, hex: shop.brandCanvasHex ?? "#FFFFFF" };

    // Step 2: Background removal.
    const bgRemovalAdapter = await getBgRemovalAdapter();
    let bgResult;
    try {
      bgResult = await bgRemovalAdapter.remove(rawUrl, canvas);
    } catch (err: unknown) {
      const isRetryable =
        err instanceof Error &&
        "statusCode" in err &&
        typeof (err as { statusCode: unknown }).statusCode === "number" &&
        (err as { statusCode: number }).statusCode >= 500;

      if (!isRetryable) {
        const failedStatus = transitionAsset(
          { id: assetId, pipelineStatus: "BG_REMOVING" },
          { kind: "PERMANENT_FAILURE" },
        );
        await prisma.$transaction(async (tx) => {
          await tx.asset.update({
            where: { id: assetId },
            data: {
              pipelineStatus: failedStatus,
              failureReason: err instanceof Error ? err.message : "bg_removal_failed",
              costCents: { increment: safetyCost },
            },
          });
          await maybeCompleteDrop(tx, dropId);
        });

        emit({
          type: "asset.failed",
          shopId,
          dropId,
          assetId,
          attempt: job.attemptsMade,
          payload: { stage: "bg-removal", reason: err instanceof Error ? err.message : "unknown" },
        });

        throw new UnrecoverableError(
          err instanceof Error ? err.message : "bg_removal_failed",
        );
      }
      throw err;
    }

    // Matting-quality routing (issue #15 policy comment). The BG-removal work
    // happened, so the credit debit fires in all three branches below — only
    // FAILED / safety-REJECTED skip the debit. The adapter reports quality; the
    // worker owns the routing:
    //   - degenerateMask  → land a PENDING_REVIEW binding directly and walk the
    //     asset to CLASSIFIED WITHOUT spending the VLM call (skip classify).
    //   - low confidence  → enqueue classify but flag it so the resulting
    //     binding is forced to PENDING_REVIEW regardless of VLM confidence.
    //   - good mask       → the existing happy path (enqueue classify, no flag).
    const degenerate = bgResult.degenerateMask;
    const lowMatting =
      !degenerate && bgResult.mattingConfidence < MATTING_REVIEW_THRESHOLD;

    // Step 3: Atomic DB transaction — persist processed key, debit credit,
    // transition the asset, and (for the degenerate case) land the review
    // binding in the same transaction.
    let capExceeded = false;

    await prisma.$transaction(async (tx) => {
      const fresh = await tx.asset.findUniqueOrThrow({
        where: { id: assetId },
        select: { pipelineStatus: true },
      });

      if (
        PAST_BG_REMOVAL.includes(
          fresh.pipelineStatus as (typeof PAST_BG_REMOVAL)[number],
        )
      ) {
        await tx.asset.update({
          where: { id: assetId },
          data: {
            r2KeyProcessed: bgResult.processedR2Key,
          },
        });
        return;
      }

      const shopRow = await tx.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { creditBalanceCache: true },
      });

      if (shopRow.creditBalanceCache < 1) {
        capExceeded = true;
        await tx.asset.update({
          where: { id: assetId },
          data: {
            pipelineStatus: "FAILED",
            failureReason: "cap_exceeded",
            costCents: { increment: safetyCost },
          },
        });
        await maybeCompleteDrop(tx, dropId);
        return;
      }

      await tx.creditTransaction.create({
        data: {
          shopId,
          delta: -1,
          reason: "BG_REMOVAL_DEBIT",
          assetId,
          dropId,
        },
      });

      const allRows = await tx.creditTransaction.findMany({
        where: { shopId },
        select: { delta: true },
      });
      const balance = allRows.reduce((acc, r) => acc + r.delta, 0);
      await tx.shop.update({
        where: { id: shopId },
        data: { creditBalanceCache: balance },
      });

      if (degenerate) {
        // Walk BG_REMOVED → CLASSIFYING → CLASSIFIED so the asset is terminal-
        // until-review (mirroring the low-VLM-confidence path), land the review
        // binding, and DO NOT enqueue classify (no VLM spend).
        const classifiedStatus = "CLASSIFIED" as const;
        await tx.asset.update({
          where: { id: assetId },
          data: {
            r2KeyProcessed: bgResult.processedR2Key,
            pipelineStatus: classifiedStatus,
            costCents: { increment: bgResult.costCents + safetyCost },
          },
        });
        await tx.binding.create({
          data: {
            assetId,
            dropId,
            reviewState: "PENDING_REVIEW",
            reviewReason: "LOW_MATTING_CONFIDENCE",
            altText: null,
          },
        });
        await maybeCompleteDrop(tx, dropId);
        return;
      }

      await tx.asset.update({
        where: { id: assetId },
        data: {
          r2KeyProcessed: bgResult.processedR2Key,
          pipelineStatus: "BG_REMOVED",
          costCents: { increment: bgResult.costCents + safetyCost },
        },
      });
    });

    if (capExceeded) {
      emit({
        type: "asset.failed",
        shopId,
        dropId,
        assetId,
        attempt: job.attemptsMade,
        payload: { stage: "bg-removal", reason: "cap_exceeded" },
      });
      return { assetId };
    }

    emit({
      type: "asset.bg-removal.completed",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
    });

    // Degenerate masks already landed a review binding and skipped the VLM.
    // The DB walked BG_REMOVED → CLASSIFYING → CLASSIFIED inside the tx, so
    // emit the intermediate classify transitions the SSE consumer expects —
    // otherwise the classify stage bar never advances for these assets until
    // a reconnect snapshot corrects it.
    if (degenerate) {
      emit({
        type: "asset.classify.started",
        shopId,
        dropId,
        assetId,
        attempt: job.attemptsMade,
      });
      emit({
        type: "asset.classify.completed",
        shopId,
        dropId,
        assetId,
        attempt: job.attemptsMade,
        payload: { reviewState: "PENDING_REVIEW", confidence: 0 },
      });
      return { assetId };
    }

    await enqueueClassify(
      {
        assetId,
        cutoutR2Key: bgResult.processedR2Key,
        dropId,
        shopId,
        lowMattingConfidence: lowMatting,
      },
      { jobId: `${assetId}--classify` },
    );

    return { assetId };
  });
}
