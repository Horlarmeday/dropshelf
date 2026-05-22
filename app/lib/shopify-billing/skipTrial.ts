// Shopify Billing wrapper — skipTrial (Path A: cancel-and-recreate).
//
// ADR 0007 offers two skip-trial paths; we use Path A — cancel the trialing
// subscription via appSubscriptionCancel, then create a new one without
// trialDays. Path A has the simpler reasoning model: two clearly separate
// Shopify mutations, one extra shopifySubscriptionId rotation to persist, and
// no implicit subscription-update semantics to reason about.
//
// On success, returns the new confirmation URL. The status flip to ACTIVE and
// the PLAN_GRANT issuance are finalized by the `app/subscriptions/update`
// webhook when Shopify confirms the charge — never by this function.
//
// Double-click defense: if a skip-trial conversion was already kicked off
// within the last 60 seconds (a new shopifySubscriptionId persisted but the
// status is still TRIAL), reject with SubscriptionAlreadyActiveError to
// prevent two pending charges from racing.

import type { PrismaClient } from "@prisma/client";

import { createSubscription } from "./createSubscription";
import type { CreditTransactionRepository } from "../credit-ledger/repository";
import type { ShopifyBillingClient } from "./billingClient";
import {
  BillingClientError,
  NoActiveSubscriptionError,
  SubscriptionAlreadyActiveError,
} from "./errors";

const DOUBLE_CLICK_WINDOW_MS = 60 * 1000;

export interface SkipTrialInput {
  readonly shopId: string;
  readonly returnUrl: string;
  readonly billingClient: ShopifyBillingClient;
  readonly db: PrismaClient;
  readonly ledger: CreditTransactionRepository;
  readonly now: Date;
}

export interface SkipTrialResult {
  readonly confirmationUrl: string;
  readonly subscriptionId: string;
}

export async function skipTrial(
  input: SkipTrialInput,
): Promise<SkipTrialResult> {
  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  if (shop.subscriptionStatus !== "TRIAL") {
    throw new NoActiveSubscriptionError(input.shopId);
  }
  if (shop.shopifySubscriptionId === null || shop.planTier === null) {
    throw new NoActiveSubscriptionError(input.shopId);
  }

  // Double-click defense: if a skip-trial conversion was kicked off within
  // the last 60s, refuse a second attempt while the first is awaiting
  // Shopify approval.
  const existingAudit = await input.db.auditLog.findFirst({
    where: {
      shopId: input.shopId,
      action: "subscription.skipped_trial",
      createdAt: {
        gte: new Date(input.now.getTime() - DOUBLE_CLICK_WINDOW_MS),
      },
    },
  });
  if (existingAudit !== null) {
    throw new SubscriptionAlreadyActiveError(input.shopId);
  }

  const oldSubscriptionId = shop.shopifySubscriptionId;
  const planTier = shop.planTier;

  const cancelResult = await input.billingClient.subscriptionCancel({
    shopDomain: shop.shopifyDomain,
    subscriptionId: oldSubscriptionId,
  });
  if (cancelResult.userErrors.length > 0) {
    throw new BillingClientError(cancelResult.userErrors);
  }

  // Clear the old subscription id; createSubscription guards on
  // `subscriptionStatus === TRIAL/ACTIVE`, so we drop into NONE for the
  // brief moment between cancel and recreate. The status flips back to
  // TRIAL after createSubscription persists, then to ACTIVE only when the
  // webhook confirms the new charge.
  await input.db.shop.update({
    where: { id: input.shopId },
    data: {
      subscriptionStatus: "NONE",
      shopifySubscriptionId: null,
      trialEndsAt: null,
    },
  });

  const created = await createSubscription({
    shopId: input.shopId,
    planTier,
    withTrial: false,
    returnUrl: input.returnUrl,
    billingClient: input.billingClient,
    db: input.db,
    now: input.now,
  });

  // createSubscription sets subscriptionStatus to NONE when withTrial=false.
  // The merchant is in flight to Shopify approval; keep status as TRIAL so
  // they retain entitlements until the new charge confirms.
  await input.db.shop.update({
    where: { id: input.shopId },
    data: { subscriptionStatus: "TRIAL" },
  });

  await input.db.auditLog.create({
    data: {
      shopId: input.shopId,
      action: "subscription.skipped_trial",
      targetType: "AppSubscription",
      targetId: created.subscriptionId,
      metadata: { previousSubscriptionId: oldSubscriptionId },
      createdAt: input.now,
    },
  });

  return {
    confirmationUrl: created.confirmationUrl,
    subscriptionId: created.subscriptionId,
  };
}
