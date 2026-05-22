// app/uninstalled webhook handler.
//
// For issue #10's scope: flip Shop.subscriptionStatus to CANCELLED and write a
// single audit row. Full GDPR deletion of shop data is #25.
//
// Idempotency: a second delivery is a no-op (status already CANCELLED → skip).

import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop: shopDomain, session } = await authenticate.webhook(request);

  if (session) {
    await db.session.deleteMany({ where: { shop: shopDomain } });
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: shopDomain },
  });
  if (shop !== null && shop.subscriptionStatus !== "CANCELLED") {
    await db.$transaction([
      db.shop.update({
        where: { id: shop.id },
        data: { subscriptionStatus: "CANCELLED" },
      }),
      db.auditLog.create({
        data: {
          shopId: shop.id,
          action: "subscription.cancelled",
          targetType: "AppSubscription",
          targetId: shop.shopifySubscriptionId,
          metadata: { source: "app/uninstalled" },
        },
      }),
    ]);
  }

  return new Response(null, { status: 200 });
};
