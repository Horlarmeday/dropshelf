// /app/subscription/upgrade — initiates an immediate, prorated plan upgrade
// (issue #22). Mirrors the plan-picker action shape: calls the billing wrapper,
// returns `{ confirmationUrl }` as data so the component breaks out of the
// embedded iframe to the Shopify approval page via useBillingRedirect.
//
// The grant + tier overwrite + recordPlanChange happen on the RETURN
// (app.subscription.upgrade-return), after Shopify approves — never here
// (Decision 5: log/grant on the confirmed transition, not on intent).
//
// `returnUrl` carries the target tier so the return handler can recover it
// (Shopify only appends `charge_id` to the returnUrl). It points at the app's
// embedded admin URL via buildBillingReturnUrl (project memory
// billing_return_embedded_context).
//
// Cap-raising: a cap-exceeded userError from Shopify (the merchant's approved
// capped amount blocks the prorated charge) is surfaced as a `confirmationUrl`
// for useBillingRedirect — Shopify returns an approval URL the merchant uses to
// raise the cap. We do NOT swallow it into a dead error.

import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  BillingClientError,
  upgradeSubscription,
} from "../lib/shopify-billing";
import { IllegalDowngradeError } from "../lib/credit-ledger/errors";
import { getBillingClientForShop } from "../lib/shopify-billing/billingClient";
import { buildBillingReturnUrl } from "../lib/auth/buildBillingReturnUrl";
import type { PlanTier } from "../lib/pricing/types";

function isPlanTier(v: string): v is PlanTier {
  return v === "STARTER" || v === "GROWTH" || v === "SCALE";
}

export interface UpgradeActionData {
  readonly confirmationUrl?: string;
  readonly error?: string;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const tier = form.get("tier");
  if (typeof tier !== "string" || !isPlanTier(tier)) {
    return Response.json({ error: "invalid tier" } satisfies UpgradeActionData, {
      status: 400,
    });
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return Response.json({ error: "unknown shop" } satisfies UpgradeActionData, {
      status: 400,
    });
  }

  // The return handler recovers the target tier from the returnUrl — Shopify
  // only appends charge_id. encodeURIComponent keeps the query well-formed when
  // buildBillingReturnUrl appends it to the admin path.
  const returnUrl = buildBillingReturnUrl({
    appPath: `/app/subscription/upgrade-return?toTier=${encodeURIComponent(tier)}`,
    request,
    shopDomain: session.shop,
  });

  try {
    // upgradeSubscription returns a confirmationUrl in BOTH the normal and the
    // cap-exceeded case (the cap-raise approval page is itself a confirmationUrl).
    // Either way the component redirects there via useBillingRedirect.
    const result = await upgradeSubscription({
      shopId: shop.id,
      toTier: tier,
      returnUrl,
      billingClient: getBillingClientForShop(session.shop),
      db,
    });
    return Response.json({
      confirmationUrl: result.confirmationUrl,
    } satisfies UpgradeActionData);
  } catch (err) {
    if (err instanceof BillingClientError) {
      return Response.json({ error: err.message } satisfies UpgradeActionData, {
        status: 400,
      });
    }
    if (err instanceof IllegalDowngradeError) {
      return Response.json(
        { error: "not an upgrade — use downgrade" } satisfies UpgradeActionData,
        { status: 400 },
      );
    }
    throw err;
  }
};
