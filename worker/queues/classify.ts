import { PrismaClient } from "@prisma/client";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";

import { transitionAsset } from "../../app/lib/drop-state/index";
import type { AssetPipelineStatus } from "../../app/lib/drop-state/index";
import { signGet } from "../../app/lib/r2/storage";
import { getVlmAdapter } from "../../app/lib/ai/index";
import { VLM_AUTO_BIND_CONFIDENCE } from "../../app/lib/ai/thresholds";
import { enqueueBindShopify } from "../queues/index";
import type { ClassifyJobData } from "../queues/index";
import { emit } from "../lib/events";
import { runWithJobLogger } from "../lib/jobLogger";
import { maybeCompleteDrop } from "../lib/maybeCompleteDrop";

const prisma = new PrismaClient();

const PAST_CLASSIFY: ReadonlyArray<AssetPipelineStatus> = [
  "CLASSIFIED",
  "BINDING_TO_SHOPIFY",
  "BOUND",
];

export async function classifyProcessor(
  job: Job<ClassifyJobData>,
): Promise<{ assetId: string }> {
  return runWithJobLogger(job, "classify", async () => {
    const { assetId, dropId, shopId } = job.data;

    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: assetId },
      include: {
        drop: {
          select: {
            id: true,
            shopId: true,
            variantSnapshot: true,
            scopedProductIds: true,
          },
        },
      },
    });

    const status = asset.pipelineStatus as AssetPipelineStatus;

    // Idempotent no-op if already past classify.
    if (PAST_CLASSIFY.includes(status)) {
      return { assetId };
    }

    // Check if a Binding already exists (retry re-entry after partial success).
    const existingBinding = await prisma.binding.findUnique({
      where: { assetId },
      select: { id: true, reviewState: true },
    });
    if (existingBinding) {
      // If a Binding exists, the classify work is done. Enqueue bind if AUTO_BOUND.
      if (existingBinding.reviewState === "AUTO_BOUND") {
        await enqueueBindShopify(
          {
            assetId,
            cutoutR2Key: asset.r2KeyProcessed ?? job.data.cutoutR2Key,
            shopId,
            productVariantId: "unknown",
            dropId,
          },
          { jobId: `${assetId}--bind` },
        );
      }
      return { assetId };
    }

    // Validate and persist the CLASSIFY_STARTED transition.
    if (status !== "CLASSIFYING") {
      const nextStatus = transitionAsset(asset, { kind: "CLASSIFY_STARTED" });
      await prisma.asset.update({
        where: { id: assetId },
        data: { pipelineStatus: nextStatus },
      });
    }

    emit({
      type: "asset.classify.started",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
    });

    const processedUrl = await signGet(
      asset.r2KeyProcessed ?? job.data.cutoutR2Key,
    );

    // Normalize variantSnapshot to VlmInput shape.
    const snapshot = asset.drop.variantSnapshot as
      | Array<{
          productId: string;
          variantId: string;
          productTitle: string;
          color: string;
          size?: string;
          position?: number;
        }>
      | null;

    const variantTargets = (snapshot ?? []).map((v) => ({
      productShopifyId: v.productId,
      variantShopifyId: v.variantId,
      productTitle: v.productTitle,
      color: v.color,
      size: v.size,
      position: v.position,
    }));

    // Load color references for the scoped products.
    const colorRefs = await prisma.colorReference.findMany({
      where: {
        shopId,
        productShopifyId: { in: asset.drop.scopedProductIds },
      },
      select: { productShopifyId: true, colorLabel: true, swatchR2Key: true },
    });

    const colorReferences = colorRefs
      .filter((cr) => cr.swatchR2Key)
      .map((cr) => ({
        productShopifyId: cr.productShopifyId,
        colorLabel: cr.colorLabel,
        imageR2Key: cr.swatchR2Key as string,
      }));

    const vlmAdapter = await getVlmAdapter();
    let vlmResult;
    try {
      vlmResult = await vlmAdapter.classifyVariant({
        imageUrl: processedUrl,
        variantTargets,
        colorReferences,
      });
    } catch (err: unknown) {
      const isRetryable =
        err instanceof Error &&
        "statusCode" in err &&
        typeof (err as { statusCode: unknown }).statusCode === "number" &&
        (err as { statusCode: number }).statusCode >= 500;

      if (!isRetryable) {
        const failedStatus = transitionAsset(asset, { kind: "PERMANENT_FAILURE" });
        await prisma.$transaction(async (tx) => {
          await tx.asset.update({
            where: { id: assetId },
            data: {
              pipelineStatus: failedStatus,
              failureReason: err instanceof Error ? err.message : "vlm_classification_failed",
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
          payload: { stage: "classify", reason: err instanceof Error ? err.message : "unknown" },
        });

        throw new UnrecoverableError(
          err instanceof Error ? err.message : "vlm_classification_failed",
        );
      }
      throw err;
    }

    // Low-matting precedence (issue #15 policy comment): when the bg-removal
    // worker flagged a low-confidence (non-degenerate) matte, the resulting
    // binding is forced to PENDING_REVIEW with reviewReason
    // LOW_MATTING_CONFIDENCE even when the VLM matched confidently — a poor
    // cutout shouldn't auto-bind however sure the VLM is. LOW_MATTING_CONFIDENCE
    // takes precedence over LOW_CHIP_CONFIDENCE so the merchant knows to look
    // at the matted output rather than at the proposed chips.
    //
    // Issue #18: a plain low-VLM-confidence review now carries
    // reviewReason = LOW_CHIP_CONFIDENCE so the Review Queue can surface
    // which path landed the binding here ("look at the chips" vs "look at
    // the cutout"). AUTO_BOUND bindings still leave the reason null.
    const lowMatting = job.data.lowMattingConfidence === true;
    const lowChipConfidence = vlmResult.confidence < VLM_AUTO_BIND_CONFIDENCE;
    const reviewState =
      lowMatting || lowChipConfidence ? "PENDING_REVIEW" : "AUTO_BOUND";
    const reviewReason = lowMatting
      ? "LOW_MATTING_CONFIDENCE"
      : lowChipConfidence
        ? "LOW_CHIP_CONFIDENCE"
        : null;

    // Create Binding row and transition asset in one transaction.
    await prisma.$transaction(async (tx) => {
      await tx.binding.create({
        data: {
          assetId,
          dropId,
          proposedProductShopifyId: vlmResult.productShopifyId,
          proposedVariantShopifyId: vlmResult.variantShopifyId,
          proposedRole: vlmResult.role,
          proposedColor: vlmResult.color,
          confidence: vlmResult.confidence,
          finalProductShopifyId: vlmResult.productShopifyId,
          finalVariantShopifyId: vlmResult.variantShopifyId,
          finalRole: vlmResult.role,
          reviewState,
          reviewReason,
          altText: vlmResult.altText,
        },
      });

      const classifiedStatus = transitionAsset(asset, { kind: "CLASSIFY_DONE" });
      await tx.asset.update({
        where: { id: assetId },
        data: {
          pipelineStatus: classifiedStatus,
          costCents: { increment: vlmResult.costCents },
        },
      });

      await maybeCompleteDrop(tx, dropId);
    });

    emit({
      type: "asset.classify.completed",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
      payload: { reviewState, confidence: vlmResult.confidence },
    });

    // AUTO_BOUND → enqueue bind-shopify. PENDING_REVIEW → stop (deferred to #18).
    if (reviewState === "AUTO_BOUND") {
      await enqueueBindShopify(
        {
          assetId,
          cutoutR2Key: asset.r2KeyProcessed ?? job.data.cutoutR2Key,
          shopId,
          productVariantId: vlmResult.variantShopifyId,
          dropId,
        },
        { jobId: `${assetId}--bind` },
      );
    }

    return { assetId };
  });
}
