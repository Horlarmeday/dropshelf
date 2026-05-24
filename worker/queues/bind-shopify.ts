import { PrismaClient } from "@prisma/client";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";

import { transitionAsset } from "../../app/lib/drop-state/index";
import type { BindShopifyJobData } from "../queues/index";
import { getShopifyBindAdapter } from "../../app/lib/ai/index";
import { MissingShopAuthError } from "../../app/lib/shopify-client";
import { emit } from "../lib/events";
import { runWithJobLogger } from "../lib/jobLogger";
import { maybeCompleteDrop } from "../lib/maybeCompleteDrop";

const prisma = new PrismaClient();

export async function bindShopifyProcessor(
  job: Job<BindShopifyJobData>,
): Promise<{ assetId: string }> {
  return runWithJobLogger(job, "bind-shopify", async () => {
    const { assetId, shopId, dropId } = job.data;

    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: assetId },
      select: { id: true, pipelineStatus: true, r2KeyProcessed: true },
    });

    const binding = await prisma.binding.findUniqueOrThrow({
      where: { assetId },
      select: {
        id: true,
        reviewState: true,
        finalProductShopifyId: true,
        finalVariantShopifyId: true,
        finalRole: true,
        altText: true,
        shopifyMediaId: true,
      },
    });

    // Idempotent no-op if already BOUND.
    if (asset.pipelineStatus === "BOUND") {
      return { assetId };
    }

    if (asset.pipelineStatus !== "BINDING_TO_SHOPIFY") {
      const nextStatus = transitionAsset(asset, { kind: "BIND_STARTED" });
      await prisma.asset.update({
        where: { id: assetId },
        data: { pipelineStatus: nextStatus },
      });
    }

    emit({
      type: "asset.bind-shopify.started",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
    });

    const shopifyBindAdapter = await getShopifyBindAdapter();
    let bindResult;
    try {
      bindResult = await shopifyBindAdapter.bind({
        shopId,
        processedR2Key: asset.r2KeyProcessed ?? job.data.cutoutR2Key,
        productShopifyId: binding.finalProductShopifyId ?? "",
        variantShopifyId: binding.finalVariantShopifyId ?? "",
        role: (binding.finalRole as "HERO" | "GALLERY") ?? "HERO",
        altText: binding.altText ?? "",
        existingShopifyMediaId: binding.shopifyMediaId ?? undefined,
      });
    } catch (err) {
      // MissingShopAuthError → the merchant must re-install/re-OAuth. We flag
      // the asset with a stable `needs_reauth` reason the UI aggregates to the
      // Drop (no DB field; derived). The Drop still completes normally so it
      // doesn't hang in PROCESSING (PRD "marks Drop as needs_reauth").
      const failureReason =
        err instanceof MissingShopAuthError
          ? "needs_reauth"
          : err instanceof Error
            ? err.message
            : "bind_shopify_failed";

      await prisma.$transaction(async (tx) => {
        await tx.asset.update({
          where: { id: assetId },
          data: {
            pipelineStatus: transitionAsset(
              { id: assetId, pipelineStatus: "BINDING_TO_SHOPIFY" },
              { kind: "PERMANENT_FAILURE" },
            ),
            failureReason,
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
        payload: {
          stage: "bind-shopify",
          reason: failureReason,
        },
      });

      throw new UnrecoverableError(failureReason);
    }

    // Persist shopifyMediaId and transition to BOUND.
    await prisma.$transaction(async (tx) => {
      await tx.binding.update({
        where: { id: binding.id },
        data: { shopifyMediaId: bindResult.shopifyMediaId },
      });

      await tx.asset.update({
        where: { id: assetId },
        data: {
          pipelineStatus: transitionAsset(
            { id: assetId, pipelineStatus: "BINDING_TO_SHOPIFY" },
            { kind: "BIND_DONE" },
          ),
          costCents: { increment: bindResult.costCents },
        },
      });

      await maybeCompleteDrop(tx, dropId);
    });

    emit({
      type: "asset.bind-shopify.completed",
      shopId,
      dropId,
      assetId,
      attempt: job.attemptsMade,
    });

    return { assetId };
  });
}
