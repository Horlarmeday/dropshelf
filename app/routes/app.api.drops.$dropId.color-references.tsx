// POST /app/api/drops/:dropId/color-references — persist a JIT-captured
// ColorReference (issue #19, ADR 0002).
//
// The JIT capture modal posts here when a merchant pastes a hex or eyedrops a
// pixel for an in-scope color that lacks a reference. The body is:
//   { productShopifyId, colorLabel, hex, source: "MERCHANT_HEX" | "MERCHANT_EYEDROPPER" }
//
// Guards (mirroring the sibling drop API routes):
//   - authenticate.admin + active-subscription.
//   - The drop must belong to the caller's shop (foreign drop → 404, no leak).
//   - productShopifyId must be in the drop's scopedProductIds (you can only
//     reference a color for a product that's actually in this Drop).
//   - hex validated/normalized server-side (rejects "green", "#12", …).
//
// Capturing a reference is OPTIONAL (ADR 0002) — this route only fires when the
// merchant chooses to. Skipping never calls it, and never blocks the pipeline.
//
// Returns 200 { reference: { id, productShopifyId, colorLabel, hex, source } }.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import {
  InvalidHexError,
  upsertColorReference,
  type MerchantCaptureSource,
} from "../lib/color-references";

interface CapturePayload {
  readonly productShopifyId?: unknown;
  readonly colorLabel?: unknown;
  readonly hex?: unknown;
  readonly source?: unknown;
}

const VALID_SOURCES: ReadonlySet<MerchantCaptureSource> = new Set([
  "MERCHANT_HEX",
  "MERCHANT_EYEDROPPER",
]);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isMerchantSource(value: unknown): value is MerchantCaptureSource {
  return typeof value === "string" && VALID_SOURCES.has(value as MerchantCaptureSource);
}

export async function action({ request, params }: ActionFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  const { shop } = await requireActiveSubscription({
    shopDomain: session.shop,
    db: prisma,
  });

  const dropId = params.dropId;
  if (!dropId) {
    return json(400, { code: "missing_drop_id" });
  }

  let payload: CapturePayload;
  try {
    payload = (await request.json()) as CapturePayload;
  } catch {
    return json(400, { code: "invalid_payload" });
  }

  const { productShopifyId, colorLabel, hex, source } = payload;
  if (
    typeof productShopifyId !== "string" ||
    productShopifyId.length === 0 ||
    typeof colorLabel !== "string" ||
    colorLabel.length === 0 ||
    typeof hex !== "string"
  ) {
    return json(400, { code: "invalid_payload" });
  }
  if (!isMerchantSource(source)) {
    return json(400, { code: "invalid_source" });
  }

  // Shop-scoped drop lookup: a foreign drop reads as not-found.
  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true, scopedProductIds: true },
  });
  if (!drop) {
    return json(404, { code: "drop_not_found" });
  }

  // You can only reference a color for a product that's in this Drop's scope.
  if (!drop.scopedProductIds.includes(productShopifyId)) {
    return json(400, { code: "product_not_in_scope" });
  }

  try {
    const reference = await upsertColorReference({
      db: prisma,
      shopId: shop.id,
      productShopifyId,
      colorLabel,
      hex,
      source,
    });
    return json(200, {
      reference: {
        id: reference.id,
        productShopifyId: reference.productShopifyId,
        colorLabel: reference.colorLabel,
        hex: reference.hex,
        source: reference.source,
      },
    });
  } catch (err) {
    if (err instanceof InvalidHexError) {
      return json(400, { code: "invalid_hex" });
    }
    throw err;
  }
}
