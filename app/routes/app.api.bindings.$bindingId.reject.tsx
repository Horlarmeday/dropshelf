// POST /app/api/bindings/:bindingId/reject — Review Queue reject (issue #18).
//
// The merchant's "this photo doesn't belong to any variant in scope" decision.
// Flips the Binding to REJECTED and transitions the Asset to REJECTED via
// the asset state machine — clearing the Drop's PIPELINE_DRAINED guard so
// Finish Drop can succeed once every binding is non-pending. No bind-shopify
// job is enqueued (PRD §"Review Queue" + issue body).
//
// 200 on success, 409 if the binding isn't PENDING_REVIEW, 404 if it doesn't
// belong to the authenticated shop, 400 on missing param.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { transitionAsset } from "../lib/drop-state";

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

  const shop = await prisma.shop.findUnique({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });
  if (!shop) {
    return json(404, { code: "binding_not_found" });
  }

  const binding = await prisma.binding.findUnique({
    where: { id: bindingId },
    select: {
      id: true,
      reviewState: true,
      drop: { select: { shopId: true } },
      asset: { select: { id: true, pipelineStatus: true } },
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

  // The asset's source state determines whether the MERCHANT_REJECTED edge
  // exists (CLASSIFIED → REJECTED is the original edge; BINDING_TO_SHOPIFY →
  // REJECTED was added for #18 to cover the #17 bind-failure path). If the
  // asset is already terminal (BOUND/REJECTED/FAILED) we don't double-
  // transition — the Binding update alone suffices.
  const assetIsTerminal =
    binding.asset.pipelineStatus === "BOUND" ||
    binding.asset.pipelineStatus === "REJECTED" ||
    binding.asset.pipelineStatus === "FAILED";

  const nextAssetStatus = assetIsTerminal
    ? binding.asset.pipelineStatus
    : transitionAsset(binding.asset, { kind: "MERCHANT_REJECTED" });

  await prisma.$transaction(async (tx) => {
    await tx.binding.update({
      where: { id: binding.id },
      data: {
        reviewState: "REJECTED",
        reviewedAt: new Date(),
      },
    });
    if (!assetIsTerminal) {
      await tx.asset.update({
        where: { id: binding.asset.id },
        data: { pipelineStatus: nextAssetStatus },
      });
    }
  });

  return json(200, {
    binding: { id: binding.id, reviewState: "REJECTED" },
    asset: { id: binding.asset.id, pipelineStatus: nextAssetStatus },
  });
}
