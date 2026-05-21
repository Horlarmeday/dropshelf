// GET /app/api/asset/:id/thumb-url — issue #5.
//
// Returns a short-lived signed GET URL for an Asset's processed (or, if not
// yet processed, raw) R2 object. Used by the Processing View (#16) when an
// SSE-provided thumbnail URL expires before the merchant clicks it.
//
// The route enforces shop-scoped authorization: the authenticated session's
// shop must own the drop that owns the asset. We deliberately do NOT expose
// raw bytes — we return JSON `{ url, expiresAt }` so the client decides when
// to refresh.

import type { LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { signGet } from "../lib/r2/storage";

const THUMB_TTL_SECONDS = 60 * 60; // 1 hour, matches PRD default.

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function loader({ request, params }: LoaderFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);
  const assetId = params.id;
  if (!assetId) {
    return jsonError(400, "asset id required");
  }

  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    select: {
      r2KeyRaw: true,
      r2KeyProcessed: true,
      drop: { select: { shop: { select: { shopifyDomain: true } } } },
    },
  });
  if (!asset) {
    return jsonError(404, "asset not found");
  }
  if (asset.drop.shop.shopifyDomain !== session.shop) {
    // Don't leak existence to other shops.
    return jsonError(404, "asset not found");
  }

  const key = asset.r2KeyProcessed ?? asset.r2KeyRaw;
  if (!key) {
    return jsonError(409, "asset has no stored object yet");
  }

  const url = await signGet(key, { ttlSeconds: THUMB_TTL_SECONDS });
  const expiresAt = new Date(Date.now() + THUMB_TTL_SECONDS * 1000).toISOString();

  return new Response(JSON.stringify({ url, expiresAt }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
