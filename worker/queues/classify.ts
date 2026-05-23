import { PrismaClient } from "@prisma/client";
import type { Job } from "bullmq";

import { transitionAsset } from "../../app/lib/drop-state/index.js";
import type { AssetPipelineStatus } from "../../app/lib/drop-state/index.js";
import { signGet } from "../../app/lib/r2/storage.js";
import { getVlmAdapter } from "../../app/lib/ai/index.js";
import { VLM_AUTO_BIND_CONFIDENCE } from "../../app/lib/ai/thresholds.js";
import { enqueueBindShopify } from "../queues/index.js";
import type { ClassifyJobData } from "../queues/index.js";
import { emit } from "../lib/events.js";
import { runWithJobLogger } from "../lib/jobLogger.js";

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

    // Idempotent no-op if already past.
    if (
      PAST_CLASSIFY.includes(
        asset.pipelineStatus as (typeof PAST_CLASSIFY)[number],
      )
    ) {
      return { assetId };
    }

    // Re-entry from retry.
    if (asset.pipelineStatus !== "CLASSIFYING") {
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
    const vlmResult = await vlmAdapter.classifyVariant({
      imageUrl: processedUrl,
      variantTargets,
      colorReferences,
    });

    const reviewState =
      vlmResult.confidence >= VLM_AUTO_BIND_CONFIDENCE
        ? "AUTO_BOUND"
        : "PENDING_REVIEW";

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
          altText: vlmResult.altText,
        },
      });

      const classifiedStatus = transitionAsset(
        { id: assetId, pipelineStatus: "CLASSIFYING" },
        { kind: "CLASSIFY_DONE" },
      );

      await tx.asset.update({
        where: { id: assetId },
        data: {
          pipelineStatus: classifiedStatus,
          costCents: { increment: vlmResult.costCents },
        },
      });
    });

    emit({
      type: "asset.classify.completed",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
      payload: {
        reviewState,
        confidence: vlmResult.confidence,
      },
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
