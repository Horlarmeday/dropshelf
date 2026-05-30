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
      // Two distinct failure paths (issue #17 AC #5):
      //
      // 1. MissingShopAuthError — the merchant must re-install/re-OAuth.
      //    This isn't a per-binding review decision (no variant to pick, no
      //    cutout to re-cut), so we keep the legacy routing: Asset FAILED
      //    with stable `needs_reauth` reason. The Drop completes normally so
      //    it doesn't hang in PROCESSING (PRD "marks Drop as needs_reauth").
      //
      // 2. Everything else (4xx variant lookup, GraphQL errors, network
      //    exhaustion — bind-shopify is attempts=1 so any non-auth throw is
      //    "persistent" by definition). Route the Binding to PENDING_REVIEW
      //    with failureReason populated and leave the Asset at
      //    BINDING_TO_SHOPIFY. Rationale:
      //      - The Review Queue (#18) only surfaces PENDING_REVIEW bindings,
      //        so this is the seam the merchant uses to fix a bad bind.
      //      - Marking the Asset FAILED would leak it out of the Review
      //        Queue filter (queue joins on Asset via Binding, but a FAILED
      //        Asset reads as "done; not actionable" to the SSE/UI).
      //      - BINDING_TO_SHOPIFY is non-terminal per the `allAssetsTerminal`
      //        guard in app/lib/drop-state/guards.ts, and PENDING_REVIEW
      //        bindings fail `hasNoPendingReviewBindings` — either guard
      //        alone holds the Drop in PROCESSING, both apply here.
      const isAuthError = err instanceof MissingShopAuthError;
      const failureReason = isAuthError
        ? "needs_reauth"
        : err instanceof Error
          ? err.message
          : "bind_shopify_failed";

      await prisma.$transaction(async (tx) => {
        if (isAuthError) {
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
        } else {
          // Route the Binding for human review; do NOT transition the Asset.
          await tx.binding.update({
            where: { id: binding.id },
            data: {
              reviewState: "PENDING_REVIEW",
              failureReason,
            },
          });
        }
        await maybeCompleteDrop(tx, dropId);
      });

      // SSE: keep the existing `asset.failed` event variant so the processing
      // screen has something to render. A dedicated `binding.review-needed`
      // event is out of scope for #17; #18 owns Review-Queue UX.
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
