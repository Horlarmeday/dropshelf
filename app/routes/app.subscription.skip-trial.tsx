// Skip-trial action endpoint — POST-only.
//
// The visible CTA lives on the Drops list empty state (banner placeholder in
// #10; real Drops list ships in #20). This route accepts the form submission,
// calls skipTrial, and redirects to the Shopify approval URL for the new
// (no-trial) charge.

import type { ActionFunctionArgs } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  NoActiveSubscriptionError,
  skipTrial,
  SubscriptionAlreadyActiveError,
} from "../lib/shopify-billing";
import { getBillingClientForShop } from "../lib/shopify-billing/billingClient";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import { buildBillingReturnUrl } from "../lib/auth/buildBillingReturnUrl";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return new Response(
      JSON.stringify({ error: "unknown shop" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  // Return to the app's embedded admin URL (admin.shopify.com/.../apps/...),
  // not our app origin — see buildBillingReturnUrl. Activation + credit grants
  // run via the app_subscriptions/update webhook, not a return loader.
  const returnUrl = buildBillingReturnUrl({
    appPath: "/app/drops",
    request,
    shopDomain: session.shop,
  });
  try {
    const result = await skipTrial({
      shopId: shop.id,
      returnUrl,
      billingClient: getBillingClientForShop(session.shop),
      db,
      ledger: new PrismaCreditTransactionRepository(db),
      now: new Date(),
    });
    // Confirmation URL is on admin.shopify.com — can't render in our embedded
    // iframe (X-Frame-Options: deny). Return it as data; the caller breaks out
    // of the iframe via App Bridge. See useBillingRedirect.
    return { confirmationUrl: result.confirmationUrl };
  } catch (err) {
    if (
      err instanceof NoActiveSubscriptionError ||
      err instanceof SubscriptionAlreadyActiveError
    ) {
      return new Response(
        JSON.stringify({ error: err.message }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    throw err;
  }
};
