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
//   4. Auto-backfills a ColorReference row per ADR 0002 — issue #19 lit this
//      up: when no reference exists for (shop, finalProduct, color), it
//      samples the processed cutout's dominant color and persists an
//      AUTO_FROM_CONFIRMED_BINDING row. Fires for ACCEPTED and CORRECTED.
//
// Returns 200 { binding: {...} } on success, 409 if the binding isn't
// PENDING_REVIEW, 404 if it doesn't belong to the authenticated shop, 400 if
// the param is missing.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { enqueueBindShopify } from "../lib/queues";
import { backfillColorReference, sampleDominantColor } from "../lib/color-references";
import { readObject } from "../lib/r2/storage";
import { logger } from "../lib/logger";
import type { BindingRole } from "@prisma/client";

interface AcceptPayload {
  readonly productShopifyId?: string;
  readonly variantShopifyId?: string;
  readonly role?: BindingRole;
  // The color label for the auto-backfill (ADR 0002). When the client knows
  // the corrected color it passes it directly (simplest path); otherwise the
  // endpoint maps finalVariantShopifyId → color via the Drop's variantSnapshot,
  // falling back to the binding's proposedColor.
  readonly colorLabel?: string;
  // Optional caller-supplied swatch hex. Still honored if present (a future
  // caller could pass one), but the live source is the photo sampler below.
  readonly swatchHex?: string;
}

// A row of the Drop.variantSnapshot JSON (subset we read for the CORRECTED
// color mapping). The snapshot is captured at scope-lock (#11).
interface SnapshotRow {
  readonly variantId: string;
  readonly color: string | null;
}

// Resolve the color label to seed a ColorReference for. Precedence:
//   1. explicit payload.colorLabel (the client already knows the corrected
//      color),
//   2. the snapshot color for finalVariantShopifyId (handles a CORRECTED
//      binding where color is variant-encoded — no finalColor column per #18),
//   3. the binding's proposedColor (ACCEPTED with no edits).
function resolveColorLabel(args: {
  payloadColorLabel?: string;
  finalVariantShopifyId: string | null;
  variantSnapshot: unknown;
  proposedColor: string | null;
}): string | null {
  if (args.payloadColorLabel && args.payloadColorLabel.length > 0) {
    return args.payloadColorLabel;
  }
  if (args.finalVariantShopifyId && Array.isArray(args.variantSnapshot)) {
    const rows = args.variantSnapshot as SnapshotRow[];
    const match = rows.find((r) => r.variantId === args.finalVariantShopifyId);
    if (match && match.color) {
      return match.color;
    }
  }
  return args.proposedColor ?? null;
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
      drop: { select: { id: true, shopId: true, variantSnapshot: true } },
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

  // Auto-backfill swatch source (ADR 0002, issue #19). Resolve the color label,
  // then — only if no reference exists for this (shop, product, color) yet —
  // sample the processed cutout's dominant color. The sampler runs OUTSIDE the
  // transaction (it does R2 + sharp I/O) and is best-effort: any failure (no
  // processed image, unreadable bytes, no confident dominant color, or an
  // explicit payload hex) just means no auto row — a missing reference never
  // blocks the accept (ADR 0002: references are optional). A wrong swatch is
  // worse than none, so sampleDominantColor returns null on low confidence and
  // we skip rather than persist a guess.
  const colorLabel = resolveColorLabel({
    payloadColorLabel: payload.colorLabel,
    finalVariantShopifyId,
    variantSnapshot: binding.drop.variantSnapshot,
    proposedColor: binding.proposedColor,
  });

  let backfillHex: string | null = null;
  if (finalProductShopifyId && colorLabel) {
    const existing = await prisma.colorReference.findUnique({
      where: {
        shopId_productShopifyId_colorLabel: {
          shopId: shop.id,
          productShopifyId: finalProductShopifyId,
          colorLabel,
        },
      },
      select: { id: true },
    });
    if (!existing) {
      if (
        typeof payload.swatchHex === "string" &&
        payload.swatchHex.length > 0
      ) {
        // A caller-supplied hex wins as the cheapest source.
        backfillHex = payload.swatchHex;
      } else if (binding.asset.r2KeyProcessed) {
        // Sample only the background-removed cutout — a raw photo would fold
        // the backdrop into the swatch and poison the reference.
        try {
          const bytes = await readObject(binding.asset.r2KeyProcessed);
          const sampled = await sampleDominantColor(bytes);
          backfillHex = sampled?.hex ?? null;
        } catch (err) {
          logger.warn(
            { err, assetId: binding.asset.id, bindingId: binding.id },
            "color-ref auto-backfill: dominant-color sampling failed; skipping",
          );
        }
      }
    }
  }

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

    // create-if-absent (ADR 0002). The upsert's update:{} preserves any row
    // that materialized between the pre-check and here (idempotent on the
    // unique key; never overwrites a merchant reference).
    if (finalProductShopifyId && colorLabel && backfillHex) {
      await backfillColorReference({
        tx,
        shopId: shop.id,
        productShopifyId: finalProductShopifyId,
        colorLabel,
        hex: backfillHex,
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
