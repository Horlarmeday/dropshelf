// POST /app/api/bindings/:bindingId/accept — Review Queue accept/correct (issue #18).
//
// Folds in "Correct": the endpoint distinguishes ACCEPTED (no edits) vs
// CORRECTED (any chip changed) by comparing the merchant's payload against
// the binding's proposed_* fields. On success it:
//   1. Writes final_* (merchant edits OR proposed_* as fallback).
//   2. Flips reviewState to ACCEPTED or CORRECTED + stamps reviewedAt.
//   3. Enqueues bind-shopify with jobId `${assetId}--bind-shopify` so a
//      retry from the merchant collapses into a single job (matches the
//      worker's idempotent re-run convention; see bg-removal.ts:371).
//   4. Optionally backfills a ColorReference row per ADR 0002 — wired but
//      currently a no-op (no swatch payload yet; lit up by a follow-up).
//
// Returns 200 { binding: {...} } on success, 409 if the binding isn't
// PENDING_REVIEW, 404 if it doesn't belong to the authenticated shop, 400 if
// the param is missing.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { enqueueBindShopify } from "../lib/queues";
import type { BindingRole } from "@prisma/client";

interface AcceptPayload {
  readonly productShopifyId?: string;
  readonly variantShopifyId?: string;
  readonly role?: BindingRole;
  // Reserved for a future slice that synthesizes a swatch from the photo
  // (ADR 0002 auto-backfill). Today nothing supplies this; the hook lives
  // below but no row materializes.
  readonly colorLabel?: string;
  readonly swatchHex?: string;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function action({ request, params }: ActionFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  await requireActiveSubscription({
    shopDomain: session.shop,
    db: prisma,
  });

  const bindingId = params.bindingId;
  if (!bindingId) {
    return json(400, { code: "missing_binding_id" });
  }

  // Best-effort JSON body. An empty body is a legitimate "accept as-proposed"
  // request, so a parse failure on an empty stream is silently treated as {}.
  let payload: AcceptPayload = {};
  try {
    const text = await request.text();
    if (text.trim().length > 0) {
      payload = JSON.parse(text) as AcceptPayload;
    }
  } catch {
    return json(400, { code: "invalid_payload" });
  }

  const shop = await prisma.shop.findUnique({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });
  if (!shop) {
    return json(404, { code: "binding_not_found" });
  }

  // Single query joins Asset + Drop so we can shop-gate and read both ids in
  // one round-trip.
  const binding = await prisma.binding.findUnique({
    where: { id: bindingId },
    select: {
      id: true,
      assetId: true,
      dropId: true,
      reviewState: true,
      proposedProductShopifyId: true,
      proposedVariantShopifyId: true,
      proposedRole: true,
      proposedColor: true,
      drop: { select: { id: true, shopId: true } },
      asset: { select: { id: true, r2KeyProcessed: true, r2KeyRaw: true } },
    },
  });

  if (!binding || binding.drop.shopId !== shop.id) {
    return json(404, { code: "binding_not_found" });
  }

  if (binding.reviewState !== "PENDING_REVIEW") {
    return json(409, {
      code: "binding_not_pending_review",
      detail: { currentState: binding.reviewState },
    });
  }

  // Compute final_*: merchant override OR fall back to proposed_*. Track
  // whether any field actually diffs from proposed_* to pick ACCEPTED vs
  // CORRECTED. Color is variant-encoded today (no finalColor column; see PR
  // notes — a Color edit must come in as a different variantShopifyId).
  const finalProductShopifyId =
    payload.productShopifyId ?? binding.proposedProductShopifyId;
  const finalVariantShopifyId =
    payload.variantShopifyId ?? binding.proposedVariantShopifyId;
  const finalRole: BindingRole | null = payload.role ?? binding.proposedRole;

  const diffed =
    (payload.productShopifyId !== undefined &&
      payload.productShopifyId !== binding.proposedProductShopifyId) ||
    (payload.variantShopifyId !== undefined &&
      payload.variantShopifyId !== binding.proposedVariantShopifyId) ||
    (payload.role !== undefined && payload.role !== binding.proposedRole);

  const nextReviewState = diffed ? "CORRECTED" : "ACCEPTED";

  await prisma.$transaction(async (tx) => {
    await tx.binding.update({
      where: { id: binding.id },
      data: {
        finalProductShopifyId,
        finalVariantShopifyId,
        finalRole,
        reviewState: nextReviewState,
        reviewedAt: new Date(),
      },
    });

    // Auto-backfill hook (ADR 0002 — "A confirmed binding may auto-populate
    // the reference for that color/Product if none exists"). This slice has
    // no swatch source — the proposed binding doesn't carry one — so the
    // upsert only runs when a future caller provides swatchHex. Comment kept
    // so the next surface (swatch-from-photo) can flip the trigger without
    // re-deriving the contract.
    const colorLabel = payload.colorLabel ?? binding.proposedColor;
    if (
      finalProductShopifyId &&
      colorLabel &&
      typeof payload.swatchHex === "string" &&
      payload.swatchHex.length > 0
    ) {
      await tx.colorReference.upsert({
        where: {
          shopId_productShopifyId_colorLabel: {
            shopId: shop.id,
            productShopifyId: finalProductShopifyId,
            colorLabel,
          },
        },
        create: {
          shopId: shop.id,
          productShopifyId: finalProductShopifyId,
          colorLabel,
          hex: payload.swatchHex,
          source: "AUTO_FROM_CONFIRMED_BINDING",
        },
        update: {},
      });
    }
  });

  // bind-shopify expects a non-null variantShopifyId. If neither proposed_*
  // nor an override supplied one (rare — only happens if the worker landed a
  // PENDING_REVIEW binding with no variant proposal), we still write the row
  // but skip the queue and surface a 409 — the merchant has to pick one.
  if (!finalVariantShopifyId) {
    return json(409, { code: "missing_variant" });
  }

  await enqueueBindShopify(
    {
      assetId: binding.asset.id,
      cutoutR2Key: binding.asset.r2KeyProcessed ?? binding.asset.r2KeyRaw,
      shopId: shop.id,
      productVariantId: finalVariantShopifyId,
      dropId: binding.drop.id,
    },
    { jobId: `${binding.asset.id}--bind-shopify` },
  );

  return json(200, {
    binding: {
      id: binding.id,
      reviewState: nextReviewState,
      finalProductShopifyId,
      finalVariantShopifyId,
      finalRole,
    },
  });
}
