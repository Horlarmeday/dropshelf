// Shopify Billing wrapper — createSubscription.
//
// Calls Shopify's appSubscriptionCreate via the injected billingClient and
// mirrors the resulting subscription onto the Shop row. The merchant is then
// redirected to `confirmationUrl` for Shopify-side approval.
//
// `cappedAmountCents` = monthlyPriceCents + (2 × monthlyCreditAllotment) ×
// overageRateCents per tier. Sized so a merchant can triple their plan's
// normal usage in a single month before hitting Shopify's cap and being
// prompted to approve a raise — the bump is then handled proactively by the
// APP_SUBSCRIPTIONS_APPROACHING_CAPPED_AMOUNT webhook (#27). Picked deliberately
// modest to avoid install-time sticker shock; sized at the top-decile real
// month, not the worst-case-nobody-plans-for. Documented in the PR.

import type { PrismaClient } from "@prisma/client";

import { BillingClientError, SubscriptionAlreadyActiveError } from "./errors";
import type { ShopifyBillingClient } from "./billingClient";
import { getPlan } from "../pricing/plans";
import type { PlanTier } from "../pricing/types";

const OVERAGE_HEADROOM_MULTIPLIER = 2;

export interface CreateSubscriptionInput {
  readonly shopId: string;
  readonly planTier: PlanTier;
  readonly withTrial: boolean;
  readonly returnUrl: string;
  readonly billingClient: ShopifyBillingClient;
  readonly db: PrismaClient;
  readonly now: Date;
}

export interface CreateSubscriptionResult {
  readonly confirmationUrl: string;
  readonly subscriptionId: string;
}

export async function createSubscription(
  input: CreateSubscriptionInput,
): Promise<CreateSubscriptionResult> {
  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  if (
    shop.subscriptionStatus === "ACTIVE" ||
    shop.subscriptionStatus === "TRIAL"
  ) {
    throw new SubscriptionAlreadyActiveError(input.shopId);
  }

  const plan = getPlan(input.planTier);
  const cappedAmountCents =
    plan.monthlyPriceCents +
    OVERAGE_HEADROOM_MULTIPLIER *
      plan.monthlyCreditAllotment *
      plan.overageRateCents;
  const name = `DropShelf ${input.planTier.charAt(0)}${input.planTier
    .slice(1)
    .toLowerCase()}`;

  const result = await input.billingClient.subscriptionCreate({
    shopDomain: shop.shopifyDomain,
    name,
    cappedAmountCents,
    returnUrl: input.returnUrl,
    ...(input.withTrial ? { trialDays: plan.trialDays } : {}),
    lineItems: [
      {
        plan: {
          appRecurringPricingDetails: {
            price: {
              amount: plan.monthlyPriceCents / 100,
              currencyCode: "USD",
            },
            interval: "EVERY_30_DAYS",
          },
        },
      },
    ],
  });

  if (result.userErrors.length > 0) {
    throw new BillingClientError(result.userErrors);
  }

  const trialEndsAt = input.withTrial
    ? new Date(input.now.getTime() + plan.trialDays * 24 * 60 * 60 * 1000)
    : null;

  // Persist the PENDING subscription but DO NOT touch subscriptionStatus. The
  // subscription Shopify just created is unapproved (PENDING) — the merchant is
  // about to be redirected to `confirmationUrl`. Writing a granting status
  // (TRIAL/ACTIVE) here would let a merchant who bounces back without approving
  // walk straight past requireActiveSubscription. A brand-new shop therefore
  // stays NONE (blocked) until the app/subscriptions/update webhook confirms
  // approval; handleSubscriptionWebhook then derives TRIAL vs ACTIVE from
  // trialEndsAt. (skipTrial re-asserts TRIAL itself for the existing-trial
  // conversion path, where the merchant already holds a real entitlement.)
  await input.db.shop.update({
    where: { id: input.shopId },
    data: {
      shopifySubscriptionId: result.subscriptionId,
      planTier: input.planTier,
      cappedAmountCents,
      trialEndsAt,
    },
  });

  return {
    confirmationUrl: result.confirmationUrl,
    subscriptionId: result.subscriptionId,
  };
}
