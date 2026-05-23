import { PrismaClient } from "@prisma/client";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";

import {
  transitionAsset,
} from "../../app/lib/drop-state/index";
import type { AssetPipelineStatus } from "../../app/lib/drop-state/index";
import { signGet } from "../../app/lib/r2/storage";
import { getSafetyAdapter, getBgRemovalAdapter } from "../../app/lib/ai/index";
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

    // Step 3: Atomic DB transaction — persist processed key, debit credit, transition to BG_REMOVED.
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

    await enqueueClassify(
      {
        assetId,
        cutoutR2Key: bgResult.processedR2Key,
        dropId,
        shopId,
      },
      { jobId: `${assetId}--classify` },
    );

    return { assetId };
  });
}
