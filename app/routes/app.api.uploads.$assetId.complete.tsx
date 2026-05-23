// POST /app/api/uploads/:assetId/complete — issue #12.
//
// Signals that the browser has finished uploading an asset's bytes to R2.
// Transitions the asset PENDING_UPLOAD → UPLOADED via the State Machine,
// enqueues a bg-removal BullMQ job (idempotent via jobId = assetId), and
// returns the new pipeline status.
//
// Idempotent: repeated calls for an already-UPLOADED asset are a no-op (200).
// Calls for assets in any other pipeline state return 409.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { transitionAsset } from "../lib/drop-state";
import { enqueueBgRemoval } from "../lib/queues";

export async function action({ request, params }: ActionFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  await requireActiveSubscription({
    shopDomain: session.shop,
    db: prisma,
  });

  const assetId = params.assetId as string;
  if (!assetId) {
    return new Response(
      JSON.stringify({ code: "missing_asset_id" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    include: { drop: { select: { shopId: true } } },
  });
  if (!asset) {
    return new Response(
      JSON.stringify({ code: "asset_not_found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }

  const shop = await prisma.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });
  if (asset.drop.shopId !== shop.id) {
    return new Response(
      JSON.stringify({ code: "asset_not_found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }

  // Already UPLOADED — idempotent no-op.
  if (asset.pipelineStatus === "UPLOADED") {
    return new Response(
      JSON.stringify({ assetId: asset.id, pipelineStatus: "UPLOADED" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  // Any state other than PENDING_UPLOAD is an illegal completion call.
  if (asset.pipelineStatus !== "PENDING_UPLOAD") {
    return new Response(
      JSON.stringify({ pipelineStatus: asset.pipelineStatus }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  }

  // Transition the asset PENDING_UPLOAD → UPLOADED via State Machine.
  const newStatus = transitionAsset(asset, { kind: "UPLOAD_COMPLETE" });

  await prisma.asset.update({
    where: { id: asset.id },
    data: { pipelineStatus: newStatus },
  });

  const sourceR2Key = asset.r2KeyRaw;
  if (!sourceR2Key) {
    return new Response(
      JSON.stringify({ code: "missing_r2_key" }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }

  // Enqueue bg-removal job. BullMQ-level dedup via jobId = assetId ensures
  // that multiple completion pings produce at most one queue entry. The
  // worker (#15) will pick this up and process it.
  await enqueueBgRemoval(
    { assetId: asset.id, sourceR2Key, dropId: asset.dropId, shopId: shop.id },
    { jobId: asset.id },
  );

  return new Response(
    JSON.stringify({ assetId: asset.id, pipelineStatus: "UPLOADED" }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}
