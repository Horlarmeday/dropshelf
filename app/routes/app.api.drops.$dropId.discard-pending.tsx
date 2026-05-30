// POST /app/api/drops/:dropId/discard-pending — issue #17.
//
// The Save-and-exit modal's "discard the M queued photos" step. Deletes only
// Asset rows at pipelineStatus === PENDING_UPLOAD that belong to the given
// Drop. Every other status is left alone — defensive guard so a stale tab
// (or a malicious caller) cannot wipe UPLOADED/BG_REMOVING/BOUND photos by
// passing their IDs.
//
// The client snapshots the queued IDs at modal-open (not at click time) so a
// file that flips queued→uploading during the merchant's wait isn't
// mis-categorized. The server, in turn, enforces the same invariant on its
// own by filtering on pipelineStatus + dropId at delete time. Two layers,
// both cheap.
//
// Request body: { assetIds: string[] }
// Response: 200 { deletedCount: number } on success.
//           400 { code: "invalid_body" } if assetIds is not an array.
//           404 { code: "drop_not_found" } if the Drop is foreign to the caller.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";

interface DiscardPendingBody {
  assetIds: string[];
}

function isDiscardPendingBody(value: unknown): value is DiscardPendingBody {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { assetIds?: unknown };
  if (!Array.isArray(candidate.assetIds)) return false;
  return candidate.assetIds.every((id) => typeof id === "string");
}

export async function action({
  request,
  params,
}: ActionFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  await requireActiveSubscription({
    shopDomain: session.shop,
    db: prisma,
  });

  const dropId = params.dropId as string;
  if (!dropId) {
    return new Response(JSON.stringify({ code: "missing_drop_id" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ code: "invalid_body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!isDiscardPendingBody(body)) {
    return new Response(JSON.stringify({ code: "invalid_body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const shop = await prisma.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });

  // Shop-scoped lookup. A foreign-shop Drop reads as 404 — no existence leak,
  // no state mutation regardless of what IDs the body carried.
  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true },
  });
  if (!drop) {
    return new Response(JSON.stringify({ code: "drop_not_found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (body.assetIds.length === 0) {
    return new Response(JSON.stringify({ deletedCount: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // The defense-in-depth seam: deleteMany filters on every dimension we
  // care about (the Drop scope, the PENDING_UPLOAD status, the explicit ID
  // list). Anything that doesn't match all three is left alone. The count
  // returned is exact — the merchant's UI can show a precise number.
  const result = await prisma.asset.deleteMany({
    where: {
      id: { in: body.assetIds },
      dropId: drop.id,
      pipelineStatus: "PENDING_UPLOAD",
    },
  });

  return new Response(JSON.stringify({ deletedCount: result.count }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
