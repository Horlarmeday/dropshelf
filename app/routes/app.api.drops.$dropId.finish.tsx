// POST /app/api/drops/:dropId/finish — "Finish Drop" action (issue #18).
//
// Fires PIPELINE_DRAINED against the Drop state machine — PROCESSING →
// COMPLETED — with the existing allAssetsTerminal +
// hasNoPendingReviewBindings guards. On a guard failure we return 409 with
// the machine's reason verbatim (the UI just keeps Finish disabled until
// the merchant resolves the cause; merchants don't see the raw reason).
//
// 200 { dropId, state, redirectTo } on success.
// 409 { code: "pipeline_not_drained", reason } when the guard rejects.
// 409 { code: "invalid_drop_state" } if the Drop isn't in PROCESSING.
// 404 on shop-ownership failure.
// 400 on missing param.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { transition, IllegalTransitionError } from "../lib/drop-state";
import type { DropTransitionContext } from "../lib/drop-state";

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

  const dropId = params.dropId;
  if (!dropId) {
    return json(400, { code: "missing_drop_id" });
  }

  const shop = await prisma.shop.findUnique({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });
  if (!shop) {
    return json(404, { code: "drop_not_found" });
  }

  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
  });
  if (!drop) {
    return json(404, { code: "drop_not_found" });
  }

  if (drop.state !== "PROCESSING") {
    return json(409, {
      code: "invalid_drop_state",
      detail: { state: drop.state },
    });
  }

  const [assets, bindings] = await Promise.all([
    prisma.asset.findMany({
      where: { dropId: drop.id },
      select: { id: true, pipelineStatus: true },
    }),
    prisma.binding.findMany({
      where: { dropId: drop.id },
      select: { id: true, reviewState: true },
    }),
  ]);

  const ctx: DropTransitionContext = {
    now: new Date(),
    drop,
    assets,
    bindings,
  };

  let nextState;
  try {
    nextState = transition(drop, { kind: "PIPELINE_DRAINED" }, ctx);
  } catch (err) {
    if (err instanceof IllegalTransitionError) {
      return json(409, {
        code: "pipeline_not_drained",
        reason: err.reason,
      });
    }
    throw err;
  }

  await prisma.drop.update({
    where: { id: drop.id },
    // Stamp completedAt alongside the state so the Drops list "Recent drops"
    // table (issue #20) can sort/date by it — the worker's maybeCompleteDrop
    // already does this; the merchant-driven Finish must too, or a Finish-
    // completed Drop would have a null completedAt.
    data: { state: nextState, completedAt: new Date() },
  });

  return json(200, {
    dropId: drop.id,
    state: nextState,
    // The Summary route (#20) is the canonical destination. The UI follows
    // this redirect with `useNavigate`.
    redirectTo: `/app/drops/${drop.id}/summary`,
  });
}
