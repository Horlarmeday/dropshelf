// Contract test: the fake billing client (testFakes.ts) and the real
// ShopifyBillingClientImpl both implement the ShopifyBillingClient interface.
//
// The compile-time check is the import-and-type-assignment below. The runtime
// check exercises the fake to confirm its response shape matches what the
// production client returns.

import { describe, expect, it } from "vitest";

import type {
  ShopifyBillingClient,
  SubscriptionCreateInput,
  SubscriptionCreateResult,
  SubscriptionCancelInput,
  SubscriptionCancelResult,
  GetSubscriptionInput,
  GetSubscriptionResult,
  UsageRecordCreateInput,
  UsageRecordCreateResult,
} from "../billingClient";
import { makeFakeBillingClient } from "../testFakes";
import { ShopifyBillingClientImpl } from "../billingClient";

describe("ShopifyBillingClient contract", () => {
  it("the fake satisfies the interface at compile time", () => {
    const fake: ShopifyBillingClient = makeFakeBillingClient();
    expect(typeof fake.subscriptionCreate).toBe("function");
    expect(typeof fake.subscriptionCancel).toBe("function");
    expect(typeof fake.getSubscription).toBe("function");
    expect(typeof fake.usageRecordCreate).toBe("function");
  });

  it("the real impl satisfies the interface at compile time", () => {
    const real: ShopifyBillingClient = new ShopifyBillingClientImpl({
      shopDomain: "example.myshopify.com",
    });
    expect(typeof real.subscriptionCreate).toBe("function");
    expect(typeof real.subscriptionCancel).toBe("function");
    expect(typeof real.getSubscription).toBe("function");
    expect(typeof real.usageRecordCreate).toBe("function");
  });

  it("fake subscriptionCreate returns a SubscriptionCreateResult shape", async () => {
    const fake = makeFakeBillingClient();
    const input: SubscriptionCreateInput = {
      shopDomain: "example.myshopify.com",
      name: "DropShelf Starter",
      cappedAmountCents: 79900,
      returnUrl: "https://example.com/return",
      trialDays: 7,
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: { amount: 49, currencyCode: "USD" },
              interval: "EVERY_30_DAYS",
            },
          },
        },
      ],
    };
    const result: SubscriptionCreateResult = await fake.subscriptionCreate(input);
    expect(result.subscriptionId).toMatch(/^gid:\/\/shopify\/AppSubscription\//);
    expect(result.confirmationUrl).toMatch(/^https:\/\//);
    expect(result.userErrors).toEqual([]);
  });

  it("fake records replacementBehavior on the upgrade path (#22)", async () => {
    const fake = makeFakeBillingClient();
    const input: SubscriptionCreateInput = {
      shopDomain: "example.myshopify.com",
      name: "DropShelf Growth",
      cappedAmountCents: 129000,
      returnUrl: "https://example.com/return",
      replacementBehavior: "STANDARD",
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: { amount: 129, currencyCode: "USD" },
              interval: "EVERY_30_DAYS",
            },
          },
        },
      ],
    };
    await fake.subscriptionCreate(input);
    expect(fake.calls.subscriptionCreate).toHaveLength(1);
    expect(fake.calls.subscriptionCreate[0]!.replacementBehavior).toBe("STANDARD");
  });

  it("fake subscriptionCancel returns a SubscriptionCancelResult shape", async () => {
    const fake = makeFakeBillingClient();
    const input: SubscriptionCancelInput = {
      shopDomain: "example.myshopify.com",
      subscriptionId: "gid://shopify/AppSubscription/123",
    };
    const result: SubscriptionCancelResult = await fake.subscriptionCancel(input);
    expect(result.subscriptionId).toBe("gid://shopify/AppSubscription/123");
    expect(result.userErrors).toEqual([]);
  });

  it("fake getSubscription returns a GetSubscriptionResult shape", async () => {
    const periodEnd = new Date("2026-06-22T00:00:00Z");
    const fake = makeFakeBillingClient({ defaultCurrentPeriodEnd: periodEnd });
    const input: GetSubscriptionInput = {
      shopDomain: "example.myshopify.com",
      subscriptionId: "gid://shopify/AppSubscription/123",
    };
    const result: GetSubscriptionResult = await fake.getSubscription(input);
    expect(result.subscriptionId).toBe("gid://shopify/AppSubscription/123");
    expect(result.currentPeriodEnd?.getTime()).toBe(periodEnd.getTime());
    expect(fake.calls.getSubscription).toHaveLength(1);
  });

  it("fake getSubscription honors seeded per-subscription state", async () => {
    const fake = makeFakeBillingClient();
    fake.subscriptions.set("gid://shopify/AppSubscription/seeded", {
      subscriptionId: "gid://shopify/AppSubscription/seeded",
      status: "CANCELLED",
      currentPeriodEnd: null,
    });
    const result = await fake.getSubscription({
      shopDomain: "example.myshopify.com",
      subscriptionId: "gid://shopify/AppSubscription/seeded",
    });
    expect(result.status).toBe("CANCELLED");
    expect(result.currentPeriodEnd).toBeNull();
  });

  it("fake usageRecordCreate returns a UsageRecordCreateResult shape (stub for #27)", async () => {
    const fake = makeFakeBillingClient();
    const input: UsageRecordCreateInput = {
      shopDomain: "example.myshopify.com",
      subscriptionLineItemId: "gid://shopify/AppSubscriptionLineItem/1",
      price: { amount: 1.5, currencyCode: "USD" },
      description: "overage 10 credits",
    };
    const result: UsageRecordCreateResult = await fake.usageRecordCreate(input);
    expect(result.usageRecordId).toMatch(/^gid:\/\//);
    expect(result.userErrors).toEqual([]);
  });
});
