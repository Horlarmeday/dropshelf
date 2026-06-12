// Shopify Billing wrapper — scheduleDowngrade (issue #22).
//
// A downgrade is QUEUED for the next billing cycle, never applied mid-cycle.
// The merchant keeps their current (higher) allotment until `currentPeriodEnd`.
// This function:
//   - persists `Shop.scheduledPlanTier = <lower tier>` (effective date =
//     `Shop.currentPeriodEnd` — the single source of truth, no separate column),
//   - audits `subscription.downgrade_scheduled` (NOT `plan_changed` — the change
//     has NOT happened; recordPlanChange fires only on the confirmed transition,
//     which is the later downgrade-effecting ops slice),
//   - writes NO ledger row and does NO mid-cycle clawback (ADR 0001 / CONTEXT
//     §Plan Changes),
//   - is idempotent: scheduling the same downgrade twice is a no-op (no second
//     audit row, no state corruption).
//
// The change is APPLIED by a later ops slice (#NN) that advances on
// `currentPeriodEnd` and calls recordPlanChange(trigger: "downgrade_effected").
// #22 does NOT build that job.

import type { PlanTier, PrismaClient } from "@prisma/client";

import { IllegalDowngradeError } from "../credit-ledger/errors";
import { getPlan } from "../pricing/plans";
import { logger as defaultLogger, type Logger } from "../logger";

export interface ScheduleDowngradeInput {
  readonly shopId: string;
  readonly toTier: PlanTier;
  readonly db: PrismaClient;
  readonly now: Date;
  readonly log?: Logger;
}

export interface ScheduleDowngradeResult {
  // The date the scheduled downgrade takes effect = Shop.currentPeriodEnd.
  readonly effectiveAt: Date;
  readonly scheduledPlanTier: PlanTier;
}

export async function scheduleDowngrade(
  input: ScheduleDowngradeInput,
): Promise<ScheduleDowngradeResult> {
  const log = input.log ?? defaultLogger;

  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  if (shop.planTier === null) {
    // No current tier means there's nothing to downgrade from.
    throw new IllegalDowngradeError(input.toTier, input.toTier);
  }
  if (shop.currentPeriodEnd === null) {
    // Without a period boundary there's no "next cycle" to schedule for.
    throw new Error(
      `scheduleDowngrade: shop ${input.shopId} has no currentPeriodEnd — cannot schedule`,
    );
  }

  // A downgrade only goes DOWN. A same-tier or higher target is not a downgrade
  // (a higher target is an upgrade — route it to upgradeSubscription).
  const fromAllotment = getPlan(shop.planTier).monthlyCreditAllotment;
  const toAllotment = getPlan(input.toTier).monthlyCreditAllotment;
  if (toAllotment >= fromAllotment) {
    throw new IllegalDowngradeError(shop.planTier, input.toTier);
  }

  const effectiveAt = shop.currentPeriodEnd;

  // Idempotent: if the same downgrade is already scheduled, no-op (no second
  // audit row). A DIFFERENT scheduled tier is overwritten (the merchant changed
  // their mind) and re-audited.
  if (shop.scheduledPlanTier === input.toTier) {
    log.debug(
      { shopId: input.shopId, toTier: input.toTier },
      "scheduleDowngrade: already scheduled — no-op",
    );
    return { effectiveAt, scheduledPlanTier: input.toTier };
  }

  await input.db.shop.update({
    where: { id: input.shopId },
    data: { scheduledPlanTier: input.toTier },
  });

  await input.db.auditLog.create({
    data: {
      shopId: input.shopId,
      action: "subscription.downgrade_scheduled",
      targetType: "AppSubscription",
      targetId: shop.shopifySubscriptionId,
      metadata: {
        fromTier: shop.planTier,
        toTier: input.toTier,
        // Effected by a later ops slice (#NN) that advances on currentPeriodEnd
        // and calls recordPlanChange(trigger: "downgrade_effected").
        effectiveAt: effectiveAt.toISOString(),
      },
      createdAt: input.now,
    },
  });

  log.info(
    { shopId: input.shopId, fromTier: shop.planTier, toTier: input.toTier },
    "scheduleDowngrade: downgrade queued for currentPeriodEnd",
  );

  return { effectiveAt, scheduledPlanTier: input.toTier };
}
