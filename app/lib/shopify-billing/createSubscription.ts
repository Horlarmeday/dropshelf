// Shopify Billing wrapper — createSubscription.
//
// Calls Shopify's appSubscriptionCreate via the injected billingClient and
// mirrors the resulting subscription onto the Shop row. The merchant is then
// redirected to `confirmationUrl` for Shopify-side approval.
//
// `cappedAmountCents` = monthlyPriceCents + 5000 × overageRateCents. Picked so
// that a worst-case 5000-photo overage month never bumps the merchant's
// usage cap. Documented in the PR.

import type { PrismaClient } from "@prisma/client";

import { BillingClientError, SubscriptionAlreadyActiveError } from "./errors";
import type { ShopifyBillingClient } from "./billingClient";
import { getPlan } from "../pricing/plans";
import type { PlanTier } from "../pricing/types";

const OVERAGE_HEADROOM_PHOTOS = 5000;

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
    plan.monthlyPriceCents + OVERAGE_HEADROOM_PHOTOS * plan.overageRateCents;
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

  await input.db.shop.update({
    where: { id: input.shopId },
    data: {
      shopifySubscriptionId: result.subscriptionId,
      planTier: input.planTier,
      subscriptionStatus: input.withTrial ? "TRIAL" : "NONE",
      cappedAmountCents,
      trialEndsAt,
    },
  });

  return {
    confirmationUrl: result.confirmationUrl,
    subscriptionId: result.subscriptionId,
  };
}
