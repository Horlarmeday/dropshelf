// Shopify Billing wrapper — shared types.
//
// Minimal local shapes for the four GraphQL mutations the wrapper needs. The
// real `@shopify/shopify-api` types are not imported here so the wrapper stays
// portable and the fake billing client can satisfy the same interface without
// pulling Shopify GraphQL types into tests.

import type { SubscriptionStatus } from "@prisma/client";

export interface ShopifyMoney {
  readonly amount: number;
  readonly currencyCode: "USD";
}

export type AppRecurringInterval = "EVERY_30_DAYS" | "ANNUAL";

export interface AppRecurringPricingDetails {
  readonly price: ShopifyMoney;
  readonly interval: AppRecurringInterval;
}

export interface AppSubscriptionLineItem {
  readonly plan: {
    readonly appRecurringPricingDetails: AppRecurringPricingDetails;
  };
}

export interface UserError {
  readonly field?: readonly string[];
  readonly message: string;
}

export interface SubscriptionWebhookPayload {
  readonly shopifySubscriptionId: string;
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date;
}
