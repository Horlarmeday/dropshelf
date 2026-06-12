// Shopify Billing wrapper — recordPlanChange (issue #50).
//
// The single writer of the `subscription.plan_changed` AuditLog row: the
// first-class, queryable lifecycle event for a subscription TIER transition.
// Today `Shop.planTier` is overwritten in place on a plan change, losing the
// prior tier and prior Shopify subscription id with no record of *that* a change
// happened, *when*, or *why*. This funnel records exactly that.
//
// It is a pure data-layer write. The orchestrator (issue #22's upgrade-return
// handler / downgrade-effecting ops job) reads `fromTier` before the overwrite,
// calls `upgradeGrant` (the ledger stays pure credit math), updates
// `Shop.planTier`, then calls this. This function does NOT mutate the Shop, does
// NOT touch the ledger, and makes NO Shopify call — it only appends one row.
//
// AuditLog is append-only: `create` only, never update/delete. `createdAt`
// defaults to now() in the schema, so no clock is injected.

import type { PlanTier, PrismaClient, Prisma } from "@prisma/client";

// The single audit action this funnel writes. Exported so orchestrators that
// need to DETECT a prior plan-change row (e.g. #22's idempotency guard) can key
// off the same constant instead of re-inlining the literal — the literal lives
// only here.
export const PLAN_CHANGED_ACTION = "subscription.plan_changed";

export interface RecordPlanChangeInput {
  readonly db: PrismaClient;
  readonly shopId: string;
  readonly fromTier: PlanTier; // non-null by contract (a real transition)
  readonly toTier: PlanTier;
  readonly fromSubscriptionId: string | null;
  readonly toSubscriptionId: string;
  readonly trigger: "upgrade" | "downgrade_effected" | "trial_activated";
}

export async function recordPlanChange(
  input: RecordPlanChangeInput,
): Promise<void> {
  const metadata: Prisma.JsonObject = {
    fromTier: input.fromTier,
    toTier: input.toTier,
    fromSubscriptionId: input.fromSubscriptionId,
    toSubscriptionId: input.toSubscriptionId,
    trigger: input.trigger,
  };

  await input.db.auditLog.create({
    data: {
      shopId: input.shopId,
      action: PLAN_CHANGED_ACTION,
      targetType: "AppSubscription",
      targetId: input.toSubscriptionId,
      metadata,
    },
  });
}
