// /app/subscription/upgrade-return — the upgrade-return handler (issue #22).
//
// Shopify performs a top-level redirect HERE after the merchant approves the
// upgrade, appending `charge_id` (the numeric AppSubscription id). The target
// tier is recovered from the `toTier` query param we set on the returnUrl
// (Shopify only appends charge_id).
//
// This is the home of the tier-transition grant + audit (the #50 call site):
// it validates the approved charge is ACTIVE, then delegates to finalizeUpgrade,
// which reads fromTier → upgradeGrant(+difference) → overwrites planTier →
// recordPlanChange(trigger: "upgrade"). It is idempotent (finalizeUpgrade
// guards on a replay), because Shopify can hit the return more than once.
//
// Boundary with the webhook: the app_subscriptions/update webhook stays a pure
// lifecycle STATUS mirror — it cannot recover fromTier (already overwritten by
// the time it fires), so it must NOT issue the upgrade grant. This route owns
// the tier transition; the webhook owns status.

import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { finalizeUpgrade } from "../lib/shopify-billing";
import { getBillingClientForShop } from "../lib/shopify-billing/billingClient";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import { logger } from "../lib/logger";
import type { PlanTier } from "../lib/pricing/types";

function isPlanTier(v: string): v is PlanTier {
  return v === "STARTER" || v === "GROWTH" || v === "SCALE";
}

// Shopify appends `charge_id` as the numeric AppSubscription id; the Admin API
// node id is the GID form.
function chargeIdToSubscriptionGid(chargeId: string): string {
  return `gid://shopify/AppSubscription/${chargeId}`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const chargeId = url.searchParams.get("charge_id");
  const toTierParam = url.searchParams.get("toTier");

  // Missing params → nothing to finalize; bounce back to Settings rather than error.
  if (
    chargeId === null ||
    toTierParam === null ||
    !isPlanTier(toTierParam)
  ) {
    logger.warn(
      { shop: session.shop, chargeId, toTier: toTierParam },
      "upgrade-return: missing/invalid charge_id or toTier — redirecting to settings",
    );
    return redirect("/app/settings");
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return redirect("/app/settings");
  }

  const billingClient = getBillingClientForShop(session.shop);
  const newSubscriptionId = chargeIdToSubscriptionGid(chargeId);

  // Validate the approved charge is ACTIVE before granting. A merchant who
  // declined the prorated charge never reaches an ACTIVE state.
  const live = await billingClient.getSubscription({
    shopDomain: session.shop,
    subscriptionId: newSubscriptionId,
  });
  if (live.status !== "ACTIVE") {
    logger.warn(
      { shopId: shop.id, newSubscriptionId, status: live.status },
      "upgrade-return: charge not ACTIVE — not finalizing",
    );
    return redirect("/app/settings");
  }

  await finalizeUpgrade({
    shopId: shop.id,
    toTier: toTierParam,
    newSubscriptionId,
    db,
    ledger: new PrismaCreditTransactionRepository(db),
  });

  return redirect("/app/settings");
};
