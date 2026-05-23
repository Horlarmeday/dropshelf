// POST /app/api/drops/:dropId/process — issue #12.
//
// The "Process N photos" action. Transitions the drop UPLOADING → PROCESSING
// via the State Machine. Route-level pre-check ensures every asset is UPLOADED
// (or beyond) before allowing the transition. This is the stronger guard on
// top of the State Machine's "at least one asset" guard.
//
// Returns 200 with { dropId, state: 'PROCESSING' } on success.
// Returns 409 uploads_in_flight if any asset is PENDING_UPLOAD.
// Returns 409 no_assets if the drop has zero assets.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { transition } from "../lib/drop-state";
import type { DropTransitionContext } from "../lib/drop-state";

export async function action({ request, params }: ActionFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  await requireActiveSubscription({
    shopDomain: session.shop,
    db: prisma,
  });

  const dropId = params.dropId as string;
  if (!dropId) {
    return new Response(
      JSON.stringify({ code: "missing_drop_id" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const shop = await prisma.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });

  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
  });
  if (!drop) {
    return new Response(
      JSON.stringify({ code: "drop_not_found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }

  // Drop must be in UPLOADING — SCOPED, PROCESSING, etc. are rejected.
  if (drop.state !== "UPLOADING") {
    return new Response(
      JSON.stringify({ code: "invalid_drop_state", detail: { state: drop.state } }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  }

  // Load assets to perform the route-level pre-check.
  const assets = await prisma.asset.findMany({
    where: { dropId: drop.id },
    select: { id: true, pipelineStatus: true },
  });

  if (assets.length === 0) {
    return new Response(
      JSON.stringify({ code: "no_assets" }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  }

  const hasPending = assets.some((a) => a.pipelineStatus === "PENDING_UPLOAD");
  if (hasPending) {
    return new Response(
      JSON.stringify({ code: "uploads_in_flight" }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  }

  // Transition UPLOADING → PROCESSING via State Machine.
  const ctx: DropTransitionContext = {
    now: new Date(),
    drop,
    assets,
    bindings: [],
  };
  const newState = transition(drop, { kind: "PROCESS_REQUESTED" }, ctx);

  await prisma.drop.update({
    where: { id: drop.id },
    data: { state: newState },
  });

  return new Response(
    JSON.stringify({ dropId: drop.id, state: newState }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}
