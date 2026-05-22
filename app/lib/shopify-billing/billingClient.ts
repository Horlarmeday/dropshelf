// Shopify Billing wrapper — billingClient.
//
// The wrapper talks to Shopify only through `ShopifyBillingClient`. Two
// implementations:
//   - `ShopifyBillingClientImpl` — real Shopify, used in production.
//     Wires up to the real Admin GraphQL client when issue #14 lands. Until
//     then, the real path throws on use; tests inject the fake explicitly.
//   - `makeFakeBillingClient` (testFakes.ts) — deterministic fixture-driven
//     fake used by every integration test.
//
// Per ADR 0007 and the issue #10 prompt, this file is the ONLY file in the
// wrapper allowed to import `@shopify/shopify-api`. The other wrapper
// functions take a `ShopifyBillingClient` as a parameter and stay portable.

import type {
  AppSubscriptionLineItem,
  UserError,
} from "./types";

export interface SubscriptionCreateInput {
  readonly shopDomain: string;
  readonly name: string;
  readonly cappedAmountCents: number;
  readonly returnUrl: string;
  readonly trialDays?: number;
  readonly lineItems: readonly AppSubscriptionLineItem[];
}

export interface SubscriptionCreateResult {
  readonly subscriptionId: string;
  readonly confirmationUrl: string;
  readonly userErrors: readonly UserError[];
}

export interface SubscriptionCancelInput {
  readonly shopDomain: string;
  readonly subscriptionId: string;
}

export interface SubscriptionCancelResult {
  readonly subscriptionId: string;
  readonly userErrors: readonly UserError[];
}

export interface UsageRecordCreateInput {
  readonly shopDomain: string;
  readonly subscriptionLineItemId: string;
  readonly price: { readonly amount: number; readonly currencyCode: "USD" };
  readonly description: string;
}

export interface UsageRecordCreateResult {
  readonly usageRecordId: string;
  readonly userErrors: readonly UserError[];
}

export interface ShopifyBillingClient {
  subscriptionCreate(input: SubscriptionCreateInput): Promise<SubscriptionCreateResult>;
  subscriptionCancel(input: SubscriptionCancelInput): Promise<SubscriptionCancelResult>;
  // Stub here; wired up in #27 (daily overage aggregation).
  usageRecordCreate(input: UsageRecordCreateInput): Promise<UsageRecordCreateResult>;
}

// Real implementation. The Admin GraphQL client is supplied by #14
// (`clientForShop`); until that lands, this throws on use. Production code
// paths obtain a client through `getBillingClientForShop` so tests can mock
// the factory.
export class ShopifyBillingClientImpl implements ShopifyBillingClient {
  constructor(private readonly opts: { readonly shopDomain: string }) {}

  async subscriptionCreate(
    _input: SubscriptionCreateInput,
  ): Promise<SubscriptionCreateResult> {
    throw new Error(
      `ShopifyBillingClientImpl.subscriptionCreate not yet wired for ${this.opts.shopDomain} — depends on issue #14 (clientForShop)`,
    );
  }

  async subscriptionCancel(
    _input: SubscriptionCancelInput,
  ): Promise<SubscriptionCancelResult> {
    throw new Error(
      `ShopifyBillingClientImpl.subscriptionCancel not yet wired for ${this.opts.shopDomain} — depends on issue #14 (clientForShop)`,
    );
  }

  async usageRecordCreate(
    _input: UsageRecordCreateInput,
  ): Promise<UsageRecordCreateResult> {
    throw new Error(
      `ShopifyBillingClientImpl.usageRecordCreate not yet wired — issue #27 implements this`,
    );
  }
}

// Factory used by route handlers. Tests mock this module to return a
// fake. Production returns the real impl, which throws until #14 wires the
// real Admin GraphQL client.
export function getBillingClientForShop(shopDomain: string): ShopifyBillingClient {
  return new ShopifyBillingClientImpl({ shopDomain });
}
