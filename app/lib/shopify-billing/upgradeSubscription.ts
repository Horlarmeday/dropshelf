// Shopify Billing wrapper — upgradeSubscription (initiation, issue #22).
//
// Kicks off an immediate, prorated plan upgrade on the Shopify side via
// `appSubscriptionCreate` with `replacementBehavior: STANDARD` (Shopify cancels
// the merchant's active subscription and prorates the swap). Returns the
// `confirmationUrl` so the route can break out of the embedded iframe to the
// Shopify approval page.
//
// What this function does NOT do (Decision 5 — log/grant on the confirmed
// transition, not on intent):
//   - It does NOT grant credits. The +difference grant is issued by
//     `finalizeUpgrade` in the return handler, AFTER Shopify approves.
//   - It does NOT overwrite `Shop.planTier`. The tier overwrite is also the
//     return handler's job (it must read `fromTier` first).
//   - It does NOT write a `subscription.plan_changed` audit row.
//
// It only records the pending new-subscription id intent: it leaves the Shop's
// current tier/status untouched so a merchant who bounces back without approving
// is unchanged. The new subscription is finalized by the upgrade-return route.

import type { PrismaClient } from "@prisma/client";

import { BillingClientError } from "./errors";
import { hasCapExceededError } from "./capRaise";
import { IllegalDowngradeError } from "../credit-ledger/errors";
import type { ShopifyBillingClient } from "./billingClient";
import { getPlan } from "../pricing/plans";
import type { PlanTier } from "../pricing/types";

const OVERAGE_HEADROOM_MULTIPLIER = 2;

export interface UpgradeSubscriptionInput {
  readonly shopId: string;
  readonly toTier: PlanTier;
  readonly returnUrl: string;
  readonly billingClient: ShopifyBillingClient;
  readonly db: PrismaClient;
}

export interface UpgradeSubscriptionResult {
  readonly confirmationUrl: string;
  readonly subscriptionId: string;
  // True when Shopify rejected the prorated charge because it exceeds the
  // merchant's approved capped amount. `confirmationUrl` then points at the
  // cap-raise approval page; the route routes the merchant there via
  // useBillingRedirect instead of showing an error.
  readonly capExceeded: boolean;
}

export async function upgradeSubscription(
  input: UpgradeSubscriptionInput,
): Promise<UpgradeSubscriptionResult> {
  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  // An "upgrade" only goes up. A same-tier or lower-tier target is not an
  // upgrade — reject so the caller routes a downgrade to scheduleDowngrade.
  if (shop.planTier !== null) {
    const fromAllotment = getPlan(shop.planTier).monthlyCreditAllotment;
    const toAllotment = getPlan(input.toTier).monthlyCreditAllotment;
    if (toAllotment <= fromAllotment) {
      throw new IllegalDowngradeError(shop.planTier, input.toTier);
    }
  }

  const plan = getPlan(input.toTier);
  const cappedAmountCents =
    plan.monthlyPriceCents +
    OVERAGE_HEADROOM_MULTIPLIER *
      plan.monthlyCreditAllotment *
      plan.overageRateCents;
  const name = `DropShelf ${input.toTier.charAt(0)}${input.toTier
    .slice(1)
    .toLowerCase()}`;

  const result = await input.billingClient.subscriptionCreate({
    shopDomain: shop.shopifyDomain,
    name,
    cappedAmountCents,
    returnUrl: input.returnUrl,
    replacementBehavior: "STANDARD",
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
    // Cap-exceeded is recoverable: Shopify still hands back a confirmationUrl
    // that doubles as the cap-raise approval page. Surface it so the route can
    // redirect the merchant there. Any OTHER userError is a real failure.
    if (hasCapExceededError(result.userErrors)) {
      return {
        confirmationUrl: result.confirmationUrl,
        subscriptionId: result.subscriptionId,
        capExceeded: true,
      };
    }
    throw new BillingClientError(result.userErrors);
  }

  return {
    confirmationUrl: result.confirmationUrl,
    subscriptionId: result.subscriptionId,
    capExceeded: false,
  };
}
