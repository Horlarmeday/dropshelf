import type { PrismaClient, Shop, SubscriptionStatus } from "@prisma/client";

import { applyTransaction } from "../credit-ledger/applyTransaction";
import { monthlyReset } from "../credit-ledger/monthlyReset";
import { welcomeGrant } from "../credit-ledger/welcomeGrant";
import type { CreditTransactionRepository } from "../credit-ledger/repository";
import { getPlan } from "../pricing/plans";
import { logger as defaultLogger, type Logger } from "../logger";
import type { SubscriptionWebhookPayload } from "./types";

export interface HandleSubscriptionWebhookInput {
  readonly payload: SubscriptionWebhookPayload;
  readonly db: PrismaClient;
  readonly ledger: CreditTransactionRepository;
  readonly now: Date;
  readonly log?: Logger;
}

export async function handleSubscriptionWebhook(
  input: HandleSubscriptionWebhookInput,
): Promise<void> {
  const log = input.log ?? defaultLogger;
  const shop = await input.db.shop.findFirst({
    where: { shopifySubscriptionId: input.payload.shopifySubscriptionId },
  });
  if (shop === null) {
    log.warn(
      { shopifySubscriptionId: input.payload.shopifySubscriptionId },
      "subscription webhook: no Shop matches shopifySubscriptionId — no-op",
    );
    return;
  }

  const previousStatus = shop.subscriptionStatus;
  const previousPeriodEnd = shop.currentPeriodEnd;
  const nextPeriodEnd = input.payload.currentPeriodEnd;
  const metadata = { source: "app/app_subscriptions/update" };

  const isTrialing =
    input.payload.status === "ACTIVE" &&
    shop.trialEndsAt !== null &&
    shop.trialEndsAt.getTime() > input.now.getTime();
  const nextStatus: SubscriptionStatus = isTrialing
    ? "TRIAL"
    : input.payload.status;

  await input.db.shop.update({
    where: { id: shop.id },
    data: {
      subscriptionStatus: nextStatus,
      currentPeriodEnd: nextPeriodEnd,
    },
  });
  log.info(
    {
      shopId: shop.id,
      shopifySubscriptionId: shop.shopifySubscriptionId,
      previousStatus,
      nextStatus,
      isTrialing,
    },
    "subscription webhook: shop status mirrored",
  );

  if (input.payload.status === "ACTIVE") {
    await handleActivation({
      shop,
      isTrialing,
      previousPeriodEnd,
      nextPeriodEnd,
      ledger: input.ledger,
      db: input.db,
      log,
    });
  } else if (statusTransitionedTo(previousStatus, nextStatus, "CANCELLED")) {
    await input.db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.cancelled",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
        metadata,
      },
    });
    log.info({ shopId: shop.id }, "subscription webhook: cancelled audited");
  } else if (statusTransitionedTo(previousStatus, nextStatus, "PAST_DUE")) {
    await input.db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.past_due",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
        metadata,
      },
    });
    log.info({ shopId: shop.id }, "subscription webhook: past_due audited");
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
  isTrialing: boolean;
  previousPeriodEnd: Date | null;
  nextPeriodEnd: Date;
  ledger: CreditTransactionRepository;
  db: PrismaClient;
  log: Logger;
}): Promise<void> {
  const { shop, isTrialing, previousPeriodEnd, nextPeriodEnd, ledger, db, log } =
    input;
  if (shop.planTier === null) {
    log.warn(
      { shopId: shop.id },
      "subscription webhook: ACTIVE but shop.planTier is null — cannot grant, skipping",
    );
    return; // can't grant without a tier; defensive
  }

  // Past the guard, planTier is a real PlanTier. Enrich subscription.activated
  // with it so first-subscription tier is queryable (#50).
  const metadata = {
    source: "app/app_subscriptions/update",
    tier: shop.planTier,
  };

  const plan = getPlan(shop.planTier);
  if (isTrialing) {
    const priorWelcome = await db.creditTransaction.count({
      where: { shopId: shop.id, reason: "WELCOME_GRANT" },
    });
    await welcomeGrant(ledger, shop.id);
    if (priorWelcome === 0) {
      await db.auditLog.create({
        data: {
          shopId: shop.id,
          action: "subscription.activated",
          targetType: "AppSubscription",
          targetId: shop.shopifySubscriptionId,
          metadata,
        },
      });
      log.info(
        { shopId: shop.id, tier: shop.planTier },
        "subscription webhook: trial approved — WELCOME granted, activated audited",
      );
    } else {
      log.debug(
        { shopId: shop.id },
        "subscription webhook: trial-window replay — welcome already granted, no-op",
      );
    }
    return;
  }

  // First paid activation in this subscription's lifetime: no PLAN_GRANT exists
  // yet. Unlock the plan allotment.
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

    await welcomeGrant(ledger, shop.id);
    await db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.activated",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
        metadata,
      },
    });
    log.info(
      {
        shopId: shop.id,
        tier: shop.planTier,
        delta: plan.monthlyCreditAllotment,
      },
      "subscription webhook: first paid activation — PLAN_GRANT + WELCOME granted, activated audited",
    );
    return;
  }

  // Replay of the same period: no period advance, do nothing more.
  const periodAdvanced =
    previousPeriodEnd === null ||
    nextPeriodEnd.getTime() > previousPeriodEnd.getTime();
  if (!periodAdvanced) {
    log.debug(
      { shopId: shop.id },
      "subscription webhook: ACTIVE replay, no period advance — no ledger change",
    );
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
      // Renewal is not a tier event; keep the original source-only metadata.
      metadata: { source: "app/app_subscriptions/update" },
    },
  });
  log.info(
    { shopId: shop.id, tier: shop.planTier },
    "subscription webhook: renewal — monthlyReset applied, renewed audited",
  );
}
