// Onboarding return — the post-Shopify-approval landing. Shopify redirects
// the merchant here after they approve the subscription; we issue the welcome
// grant, write the audit row, and bounce them to /app/drops.
//
// Idempotency: the Credit Ledger's welcomeGrant returns null on retry (one
// WELCOME_GRANT row per shop, ever); we mirror that for the audit row.

import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { welcomeGrant } from "../lib/credit-ledger";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const chargeId = url.searchParams.get("charge_id");
  if (chargeId === null) {
    return new Response(
      JSON.stringify({ error: "missing charge_id" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return new Response(
      JSON.stringify({ error: "unknown shop" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const ledger = new PrismaCreditTransactionRepository(db);
  const granted = await welcomeGrant(ledger, shop.id);
  if (granted !== null) {
    await db.auditLog.create({
      data: {
        shopId: shop.id,
        action: "subscription.approved",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
        metadata: { chargeId },
      },
    });
  }

  return redirect("/app/drops");
};

export default function OnboardingReturn() {
  return null;
}
