// /app/subscription/downgrade — schedules a plan downgrade for the next billing
// cycle (issue #22). An in-app DB write — NO Shopify redirect. The merchant
// keeps their current allotment until currentPeriodEnd; the change is applied by
// a later ops slice. Returns success data the component reads off its fetcher.

import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { scheduleDowngrade } from "../lib/shopify-billing";
import { IllegalDowngradeError } from "../lib/credit-ledger/errors";
import type { PlanTier } from "../lib/pricing/types";

function isPlanTier(v: string): v is PlanTier {
  return v === "STARTER" || v === "GROWTH" || v === "SCALE";
}

export interface DowngradeActionData {
  readonly ok?: true;
  readonly scheduledPlanTier?: PlanTier;
  readonly effectiveAt?: string;
  readonly error?: string;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const tier = form.get("tier");
  if (typeof tier !== "string" || !isPlanTier(tier)) {
    return Response.json(
      { error: "invalid tier" } satisfies DowngradeActionData,
      { status: 400 },
    );
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return Response.json(
      { error: "unknown shop" } satisfies DowngradeActionData,
      { status: 400 },
    );
  }

  try {
    const result = await scheduleDowngrade({
      shopId: shop.id,
      toTier: tier,
      db,
      now: new Date(),
    });
    return Response.json({
      ok: true as const,
      scheduledPlanTier: result.scheduledPlanTier,
      effectiveAt: result.effectiveAt.toISOString(),
    } satisfies DowngradeActionData);
  } catch (err) {
    if (err instanceof IllegalDowngradeError) {
      return Response.json(
        { error: "not a downgrade" } satisfies DowngradeActionData,
        { status: 400 },
      );
    }
    throw err;
  }
};
