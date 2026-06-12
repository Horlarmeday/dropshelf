// Shopify Billing wrapper — cancelScheduledDowngrade (issue #22).
//
// Clears a pending downgrade (`Shop.scheduledPlanTier = null`) while still
// BEFORE `currentPeriodEnd`, and audits `subscription.downgrade_cancelled`.
// Writes no ledger row — the merchant never lost credits, so there is nothing
// to restore. Idempotent: cancelling when nothing is scheduled is a no-op.

import type { PrismaClient } from "@prisma/client";

import { logger as defaultLogger, type Logger } from "../logger";

export interface CancelScheduledDowngradeInput {
  readonly shopId: string;
  readonly db: PrismaClient;
  readonly now: Date;
  readonly log?: Logger;
}

export async function cancelScheduledDowngrade(
  input: CancelScheduledDowngradeInput,
): Promise<void> {
  const log = input.log ?? defaultLogger;

  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  if (shop.scheduledPlanTier === null) {
    log.debug(
      { shopId: input.shopId },
      "cancelScheduledDowngrade: nothing scheduled — no-op",
    );
    return;
  }

  // Only meaningful before the period end — after it, the later ops slice has
  // (or will have) already effected the change. Guard defensively.
  if (
    shop.currentPeriodEnd !== null &&
    input.now.getTime() >= shop.currentPeriodEnd.getTime()
  ) {
    log.warn(
      { shopId: input.shopId },
      "cancelScheduledDowngrade: past currentPeriodEnd — too late to cancel, no-op",
    );
    return;
  }

  const cancelledTier = shop.scheduledPlanTier;

  await input.db.shop.update({
    where: { id: input.shopId },
    data: { scheduledPlanTier: null },
  });

  await input.db.auditLog.create({
    data: {
      shopId: input.shopId,
      action: "subscription.downgrade_cancelled",
      targetType: "AppSubscription",
      targetId: shop.shopifySubscriptionId,
      metadata: {
        fromTier: shop.planTier,
        cancelledScheduledTier: cancelledTier,
      },
      createdAt: input.now,
    },
  });

  log.info(
    { shopId: input.shopId, cancelledTier },
    "cancelScheduledDowngrade: pending downgrade cleared",
  );
}
