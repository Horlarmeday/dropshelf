// Shopify Billing wrapper — fixture-driven fake client.
//
// The fake records every call and returns deterministic, well-shaped responses
// matching the real Shopify GraphQL contract. The integration tests inject the
// fake; production code never imports this file.

import type {
  GetSubscriptionInput,
  GetSubscriptionResult,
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
    getSubscription: GetSubscriptionInput[];
    usageRecordCreate: UsageRecordCreateInput[];
  };
  // Per-subscription state the fake returns from getSubscription. Tests seed
  // this to control the currentPeriodEnd the webhook handler reads.
  readonly subscriptions: Map<string, GetSubscriptionResult>;
}

export interface MakeFakeBillingClientOptions {
  // Default currentPeriodEnd returned for any subscription not explicitly
  // seeded via `subscriptions`. Defaults to null (no billing period yet).
  readonly defaultCurrentPeriodEnd?: Date | null;
}

let fakeCounter = 0;
function nextFakeId(prefix: string): string {
  fakeCounter += 1;
  return `gid://shopify/${prefix}/${fakeCounter}`;
}

export function makeFakeBillingClient(
  options: MakeFakeBillingClientOptions = {},
): FakeBillingClient {
  const calls: FakeBillingClient["calls"] = {
    subscriptionCreate: [],
    subscriptionCancel: [],
    getSubscription: [],
    usageRecordCreate: [],
  };
  const subscriptions = new Map<string, GetSubscriptionResult>();
  const defaultPeriodEnd = options.defaultCurrentPeriodEnd ?? null;

  return {
    calls,
    subscriptions,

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

    async getSubscription(
      input: GetSubscriptionInput,
    ): Promise<GetSubscriptionResult> {
      calls.getSubscription.push(input);
      const seeded = subscriptions.get(input.subscriptionId);
      if (seeded) return seeded;
      return {
        subscriptionId: input.subscriptionId,
        status: "ACTIVE",
        currentPeriodEnd: defaultPeriodEnd,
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
