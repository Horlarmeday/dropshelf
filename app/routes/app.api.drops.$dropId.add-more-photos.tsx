// POST /app/api/drops/:dropId/add-more-photos — issue #17.
//
// The "Add more photos" entry point. While a Drop is mid-pipeline (state =
// PROCESSING), the merchant clicks this from the processing screen to tack
// additional photos onto the same Drop. The action transitions the Drop
// PROCESSING → UPLOADING via the State Machine (the ADD_MORE_PHOTOS event)
// and redirects to /app/drops/new/upload?dropId=<id> so the upload wizard
// renders for the same Drop.
//
// Why a dedicated action endpoint rather than a query flag on the upload
// loader: keeps the loader idempotent (no side effects on GET), makes the
// transition explicit and auditable, and returns a clean 409 on an illegal
// transition (e.g. the merchant's tab was stale and the Drop is now
// COMPLETED) without baking state mutation into a GET.
//
// Existing in-flight assets on the Drop are NOT touched. The worker's
// idempotent no-op guards (classify.ts checks for an existing Binding;
// bg-removal.ts checks the PAST_BG_REMOVAL set) handle them safely while
// the merchant uploads more. When the merchant clicks "Process N more" on
// the upload screen, the existing process.tsx action filters new work to
// pipelineStatus === "UPLOADED" — already-BOUND assets are skipped.
//
// Returns 302 to /app/drops/new/upload?dropId=<id> on success.
// Returns 409 invalid_drop_state if the Drop is not in PROCESSING.
// Returns 404 drop_not_found if the Drop doesn't belong to the caller's shop.

import { redirect, type ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { transition, IllegalTransitionError } from "../lib/drop-state";
import type { DropTransitionContext } from "../lib/drop-state";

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

  const shop = await prisma.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });

  // findFirst scoped to the caller's shopId — a foreign Drop reads as
  // not-found, no existence leak across shops.
  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
  });
  if (!drop) {
    return new Response(JSON.stringify({ code: "drop_not_found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Route-level pre-check: only PROCESSING is a valid source for
  // ADD_MORE_PHOTOS. The state machine would reject anything else with
  // IllegalTransitionError, but checking here lets us return a structured
  // 409 with the current state so the UI can surface a clear message
  // (e.g. "this Drop already completed; create a new one").
  if (drop.state !== "PROCESSING") {
    return new Response(
      JSON.stringify({
        code: "invalid_drop_state",
        detail: { state: drop.state },
      }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    );
  }

  const assets = await prisma.asset.findMany({
    where: { dropId: drop.id },
    select: { id: true, pipelineStatus: true },
  });
  const bindings = await prisma.binding.findMany({
    where: { dropId: drop.id },
    select: { id: true, reviewState: true },
  });

  const ctx: DropTransitionContext = {
    now: new Date(),
    drop,
    assets,
    bindings,
  };

  let newState;
  try {
    newState = transition(drop, { kind: "ADD_MORE_PHOTOS" }, ctx);
  } catch (err) {
    if (err instanceof IllegalTransitionError) {
      // Belt-and-braces: the route-level check above should catch every
      // illegal source state, but if the state machine grows new guards
      // (#18 may), this preserves the 409 contract.
      return new Response(
        JSON.stringify({
          code: "invalid_drop_state",
          detail: { state: drop.state },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );
    }
    throw err;
  }

  await prisma.drop.update({
    where: { id: drop.id },
    data: { state: newState },
  });

  // Redirect to the upload wizard with the existing Drop ID. The upload
  // loader (app.drops.new.upload.tsx) already handles state === UPLOADING
  // by rendering the upload UI, so no further changes are needed there.
  return redirect(`/app/drops/new/upload?dropId=${drop.id}`);
}
