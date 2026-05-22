// Shopify Billing wrapper — handleSubscriptionWebhook.
//
// Invoked by /webhooks/app/subscriptions/update. Mirrors Shopify status onto
// Shop and issues PLAN_GRANT exactly once per billing period.
//
// Idempotency model:
//   - First-time ACTIVE: detected by status=ACTIVE AND no PLAN_GRANT exists
//     yet for this shop. Writes PLAN_GRANT via applyTransaction (NOT
//     monthlyReset — there's no prior period to expire).
//   - Renewal: detected by status=ACTIVE AND currentPeriodEnd advancing past
//     the persisted value. Delegates to monthlyReset, which writes EXPIRATION
//     for the leftover and PLAN_GRANT for the new period in one transaction.
//   - Replay: status=ACTIVE with no currentPeriodEnd change → no ledger
//     change, no audit row.

import type { PrismaClient, Shop, SubscriptionStatus } from "@prisma/client";

import { applyTransaction } from "../credit-ledger/applyTransaction";
import { monthlyReset } from "../credit-ledger/monthlyReset";
import type { CreditTransactionRepository } from "../credit-ledger/repository";
import { getPlan } from "../pricing/plans";
import type { SubscriptionWebhookPayload } from "./types";

export interface HandleSubscriptionWebhookInput {
  readonly payload: SubscriptionWebhookPayload;
  readonly db: PrismaClient;
  readonly ledger: CreditTransactionRepository;
  readonly now: Date;
}

export async function handleSubscriptionWebhook(
  input: HandleSubscriptionWebhookInput,
): Promise<void> {
  const shop = await input.db.shop.findFirst({
    where: { shopifySubscriptionId: input.payload.shopifySubscriptionId },
  });
  if (shop === null) {
    return; // unknown subscription — no-op
  }

  const previousStatus = shop.subscriptionStatus;
  const previousPeriodEnd = shop.currentPeriodEnd;
  const nextStatus = input.payload.status;
  const nextPeriodEnd = input.payload.currentPeriodEnd;

  await input.db.shop.update({
    where: { id: shop.id },
    data: {
      subscriptionStatus: nextStatus,
      currentPeriodEnd: nextPeriodEnd,
    },
  });

  if (nextStatus === "ACTIVE") {
    await handleActivation({
      shop,
      previousPeriodEnd,
      nextPeriodEnd,
      ledger: input.ledger,
      db: input.db,
    });
  } else if (statusTransitionedTo(previousStatus, nextStatus, "CANCELLED")) {
    await input.db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.cancelled",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
      },
    });
  } else if (statusTransitionedTo(previousStatus, nextStatus, "PAST_DUE")) {
    await input.db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.past_due",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
      },
    });
  }
}

function statusTransitionedTo(
  prev: SubscriptionStatus,
  next: SubscriptionStatus,
  target: SubscriptionStatus,
): boolean {
  return next === target && prev !== target;
}

async function handleActivation(input: {
  shop: Shop;
  previousPeriodEnd: Date | null;
  nextPeriodEnd: Date;
  ledger: CreditTransactionRepository;
  db: PrismaClient;
}): Promise<void> {
  const { shop, previousPeriodEnd, nextPeriodEnd, ledger, db } = input;
  if (shop.planTier === null) {
    return; // can't grant without a tier; defensive
  }

  const plan = getPlan(shop.planTier);

  // First activation in this subscription's lifetime: no PLAN_GRANT exists yet.
  const priorPlanGrants = await db.creditTransaction.count({
    where: { shopId: shop.id, reason: "PLAN_GRANT" },
  });

  if (priorPlanGrants === 0) {
    await applyTransaction(ledger, {
      shopId: shop.id,
      delta: plan.monthlyCreditAllotment,
      reason: "PLAN_GRANT",
      metadata: {
        monthlyResetPeriod: nextPeriodEnd.toISOString(),
        tier: shop.planTier,
      },
    });
    await db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.activated",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
      },
    });
    return;
  }

  // Replay of the same period: no period advance, do nothing more.
  const periodAdvanced =
    previousPeriodEnd === null ||
    nextPeriodEnd.getTime() > previousPeriodEnd.getTime();
  if (!periodAdvanced) {
    return;
  }

  // New billing period: expire leftover + grant new allotment atomically.
  await monthlyReset(ledger, shop.id, shop.planTier, nextPeriodEnd);
  await db.auditLog.create({
    data: {
      shopId: shop.id,
      action: "subscription.renewed",
      targetType: "AppSubscription",
      targetId: shop.shopifySubscriptionId,
    },
  });
}
