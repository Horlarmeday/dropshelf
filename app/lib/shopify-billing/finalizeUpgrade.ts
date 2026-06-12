// Shopify Billing wrapper — finalizeUpgrade (issue #22, the #50 call site).
//
// The upgrade-return handler's orchestration, after Shopify approves the upgrade.
// This is the FIRST caller of #50's `recordPlanChange` — it imports the funnel
// and does NOT hand-roll the `subscription.plan_changed` audit write.
//
// Sequence (the #50 orchestrator contract, tasks/subscription-plan-change-history.md:100):
//   1. read `fromTier = Shop.planTier` BEFORE the overwrite
//   2. `upgradeGrant(fromTier, toTier)` — the ledger grants the +DIFFERENCE
//      (Starter 500 → Growth 2000 = +1500, never the full 2000), stays pure
//      credit math
//   3. overwrite `Shop.planTier = toTier` (+ rotate shopifySubscriptionId)
//   4. `recordPlanChange({ ..., trigger: "upgrade" })`
//
// Idempotent: Shopify can redirect to the return URL more than once. A replay
// must write NO second grant and NO second audit row. We detect a completed
// finalization by the presence of a `subscription.plan_changed` row whose
// metadata.toSubscriptionId equals this subscription id, and short-circuit.
//
// The grant + tier overwrite + audit are NOT done by the webhook (it can't
// recover `fromTier`, already overwritten) — the webhook stays a pure lifecycle
// status mirror. This handler owns the tier-transition grant + audit.

import type { PlanTier, PrismaClient } from "@prisma/client";

import { recordPlanChange, PLAN_CHANGED_ACTION } from "./recordPlanChange";
import { upgradeGrant } from "../credit-ledger/upgradeGrant";
import type { CreditTransactionRepository } from "../credit-ledger/repository";
import { logger as defaultLogger, type Logger } from "../logger";

export interface FinalizeUpgradeInput {
  readonly shopId: string;
  readonly toTier: PlanTier;
  readonly newSubscriptionId: string;
  readonly db: PrismaClient;
  readonly ledger: CreditTransactionRepository;
  readonly log?: Logger;
}

export async function finalizeUpgrade(
  input: FinalizeUpgradeInput,
): Promise<void> {
  const log = input.log ?? defaultLogger;

  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  // Idempotency guard: a completed finalization for this subscription id has a
  // plan_changed row with metadata.toSubscriptionId === newSubscriptionId. On a
  // replay, short-circuit before granting or auditing again.
  const alreadyFinalized = await input.db.auditLog.findFirst({
    where: {
      shopId: input.shopId,
      action: PLAN_CHANGED_ACTION,
      metadata: {
        path: ["toSubscriptionId"],
        equals: input.newSubscriptionId,
      },
    },
  });
  if (alreadyFinalized !== null) {
    log.debug(
      { shopId: input.shopId, newSubscriptionId: input.newSubscriptionId },
      "finalizeUpgrade: replay — already finalized, no-op",
    );
    return;
  }

  // 1. read fromTier BEFORE the overwrite.
  const fromTier = shop.planTier;
  if (fromTier === null) {
    // No prior tier means this isn't a tier transition (a fresh subscribe is
    // handled by createSubscription + the webhook). Defensive: nothing to do.
    log.warn(
      { shopId: input.shopId },
      "finalizeUpgrade: shop.planTier is null — not a tier transition, no-op",
    );
    return;
  }
  const fromSubscriptionId = shop.shopifySubscriptionId;

  // 2. grant the +difference (null on same-tier — no over-credit).
  const grant = await upgradeGrant(
    input.ledger,
    input.shopId,
    fromTier,
    input.toTier,
  );

  if (grant === null) {
    // Same-tier "upgrade": no grant, and not a real transition — do not audit.
    // Still rotate the subscription id so the Shop mirrors Shopify's state.
    await input.db.shop.update({
      where: { id: input.shopId },
      data: { shopifySubscriptionId: input.newSubscriptionId },
    });
    log.debug(
      { shopId: input.shopId, tier: input.toTier },
      "finalizeUpgrade: same-tier — no grant, no plan_changed row",
    );
    return;
  }

  // 3. overwrite planTier + rotate the subscription id. subscriptionStatus is
  //    owned by the webhook lifecycle mirror; leave it as-is (ACTIVE stays
  //    ACTIVE through a STANDARD replacement).
  await input.db.shop.update({
    where: { id: input.shopId },
    data: {
      planTier: input.toTier,
      shopifySubscriptionId: input.newSubscriptionId,
    },
  });

  // 4. record the confirmed transition through the #50 funnel.
  await recordPlanChange({
    db: input.db,
    shopId: input.shopId,
    fromTier,
    toTier: input.toTier,
    fromSubscriptionId,
    toSubscriptionId: input.newSubscriptionId,
    trigger: "upgrade",
  });

  log.info(
    {
      shopId: input.shopId,
      fromTier,
      toTier: input.toTier,
      delta: grant.delta,
    },
    "finalizeUpgrade: upgrade finalized — difference granted, plan_changed audited",
  );
}
