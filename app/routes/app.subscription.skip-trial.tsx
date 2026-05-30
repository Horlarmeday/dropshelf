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
