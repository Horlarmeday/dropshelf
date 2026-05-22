// Shopify Billing wrapper — fixture-driven fake client.
//
// The fake records every call and returns deterministic, well-shaped responses
// matching the real Shopify GraphQL contract. The integration tests inject the
// fake; production code never imports this file.

import type {
  ShopifyBillingClient,
  SubscriptionCancelInput,
  SubscriptionCancelResult,
  SubscriptionCreateInput,
  SubscriptionCreateResult,
  UsageRecordCreateInput,
  UsageRecordCreateResult,
} from "./billingClient";

export interface FakeBillingClient extends ShopifyBillingClient {
  readonly calls: {
    subscriptionCreate: (SubscriptionCreateInput & {
      responseSubscriptionId: string;
    })[];
    subscriptionCancel: SubscriptionCancelInput[];
    usageRecordCreate: UsageRecordCreateInput[];
  };
}

let fakeCounter = 0;
function nextFakeId(prefix: string): string {
  fakeCounter += 1;
  return `gid://shopify/${prefix}/${fakeCounter}`;
}

export function makeFakeBillingClient(): FakeBillingClient {
  const calls: FakeBillingClient["calls"] = {
    subscriptionCreate: [],
    subscriptionCancel: [],
    usageRecordCreate: [],
  };

  return {
    calls,

    async subscriptionCreate(
      input: SubscriptionCreateInput,
    ): Promise<SubscriptionCreateResult> {
      const subscriptionId = nextFakeId("AppSubscription");
      calls.subscriptionCreate.push({ ...input, responseSubscriptionId: subscriptionId });
      return {
        subscriptionId,
        confirmationUrl: `https://shopify.example/confirm/${subscriptionId.split("/").pop()}`,
        userErrors: [],
      };
    },

    async subscriptionCancel(
      input: SubscriptionCancelInput,
    ): Promise<SubscriptionCancelResult> {
      calls.subscriptionCancel.push(input);
      return {
        subscriptionId: input.subscriptionId,
        userErrors: [],
      };
    },

    async usageRecordCreate(
      input: UsageRecordCreateInput,
    ): Promise<UsageRecordCreateResult> {
      calls.usageRecordCreate.push(input);
      return {
        usageRecordId: nextFakeId("AppUsageRecord"),
        userErrors: [],
      };
    },
  };
}
