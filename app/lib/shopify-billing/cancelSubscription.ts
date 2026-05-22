// Shopify Billing wrapper — cancelSubscription.
//
// Calls appSubscriptionCancel, flips Shop.subscriptionStatus to CANCELLED, and
// writes one AuditLog row. Does NOT touch the credit ledger — historical
// credits remain visible; the merchant just can't run new Drops. A second call
// on an already-CANCELLED shop is a no-op.

import type { PrismaClient } from "@prisma/client";

import {
  BillingClientError,
  NoActiveSubscriptionError,
} from "./errors";
import type { ShopifyBillingClient } from "./billingClient";

export interface CancelSubscriptionInput {
  readonly shopId: string;
  readonly billingClient: ShopifyBillingClient;
  readonly db: PrismaClient;
}

export async function cancelSubscription(
  input: CancelSubscriptionInput,
): Promise<void> {
  const shop = await input.db.shop.findUniqueOrThrow({
    where: { id: input.shopId },
  });

  if (shop.subscriptionStatus === "CANCELLED") {
    return; // idempotent no-op
  }

  if (shop.shopifySubscriptionId === null) {
    throw new NoActiveSubscriptionError(input.shopId);
  }

  const result = await input.billingClient.subscriptionCancel({
    shopDomain: shop.shopifyDomain,
    subscriptionId: shop.shopifySubscriptionId,
  });
  if (result.userErrors.length > 0) {
    throw new BillingClientError(result.userErrors);
  }

  await input.db.$transaction([
    input.db.shop.update({
      where: { id: input.shopId },
      data: { subscriptionStatus: "CANCELLED" },
    }),
    input.db.auditLog.create({
      data: {
        shopId: input.shopId,
        action: "subscription.cancelled",
        targetType: "AppSubscription",
        targetId: shop.shopifySubscriptionId,
      },
    }),
  ]);
}
