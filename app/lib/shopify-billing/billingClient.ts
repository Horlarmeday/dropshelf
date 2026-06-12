// Shopify Billing wrapper — billingClient.
//
// The wrapper talks to Shopify only through `ShopifyBillingClient`. Two
// implementations:
//   - `ShopifyBillingClientImpl` — real Shopify, used in production. Goes
//     through the canonical `clientForShop` factory (#14) for all Admin
//     GraphQL I/O. `usageRecordCreate` remains a stub until #27.
//   - `makeFakeBillingClient` (testFakes.ts) — deterministic fixture-driven
//     fake used by every integration test.
//
// `subscriptionCreate` sends `test: true` outside production so subscriptions
// can be approved on dev stores without a real charge.

import prisma from "../../db.server";
import { clientForShop } from "../shopify-client";

import type {
  AppSubscriptionLineItem,
  UserError,
} from "./types";

// Shopify's AppSubscriptionReplacementBehavior. `STANDARD` cancels the merchant's
// existing active subscription and prorates the swap — the upgrade path (#22).
// Omitted entirely on a fresh subscribe (plan-picker / skip-trial), where there
// is no active subscription to replace.
export type AppSubscriptionReplacementBehavior = "STANDARD";

export interface SubscriptionCreateInput {
  readonly shopDomain: string;
  readonly name: string;
  readonly cappedAmountCents: number;
  readonly returnUrl: string;
  readonly trialDays?: number;
  // Set to "STANDARD" on an upgrade so Shopify replaces the active subscription
  // and prorates immediately (issue #22). Left undefined on a first subscribe.
  readonly replacementBehavior?: AppSubscriptionReplacementBehavior;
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

export interface GetSubscriptionInput {
  readonly shopDomain: string;
  readonly subscriptionId: string;
}

export interface GetSubscriptionResult {
  readonly subscriptionId: string;
  readonly status: string;
  // Shopify's app_subscriptions/update webhook payload omits the current
  // period end, so the handler reads it from the Admin API instead. Null when
  // Shopify hasn't established a billing period yet (e.g. still PENDING).
  readonly currentPeriodEnd: Date | null;
}

export interface ShopifyBillingClient {
  subscriptionCreate(input: SubscriptionCreateInput): Promise<SubscriptionCreateResult>;
  subscriptionCancel(input: SubscriptionCancelInput): Promise<SubscriptionCancelResult>;
  // Reads live subscription state (status + currentPeriodEnd) from the Admin
  // API. The webhook payload carries neither reliably, so the
  // app_subscriptions/update handler fetches them here.
  getSubscription(input: GetSubscriptionInput): Promise<GetSubscriptionResult>;
  // Stub here; wired up in #27 (daily overage aggregation).
  usageRecordCreate(input: UsageRecordCreateInput): Promise<UsageRecordCreateResult>;
}

// ─────────────────────────────────────────────────────────────────────────
// GraphQL operations (Admin API 2026-01).
// ─────────────────────────────────────────────────────────────────────────

const APP_SUBSCRIPTION_CREATE = /* GraphQL */ `
  mutation BillingSubscriptionCreate(
    $name: String!
    $returnUrl: URL!
    $test: Boolean
    $trialDays: Int
    $replacementBehavior: AppSubscriptionReplacementBehavior
    $lineItems: [AppSubscriptionLineItemInput!]!
  ) {
    appSubscriptionCreate(
      name: $name
      returnUrl: $returnUrl
      test: $test
      trialDays: $trialDays
      replacementBehavior: $replacementBehavior
      lineItems: $lineItems
    ) {
      appSubscription { id }
      confirmationUrl
      userErrors { field message }
    }
  }
`;

const APP_SUBSCRIPTION_CANCEL = /* GraphQL */ `
  mutation BillingSubscriptionCancel($id: ID!, $prorate: Boolean) {
    appSubscriptionCancel(id: $id, prorate: $prorate) {
      appSubscription { id }
      userErrors { field message }
    }
  }
`;

const APP_SUBSCRIPTION_GET = /* GraphQL */ `
  query BillingSubscriptionGet($id: ID!) {
    node(id: $id) {
      ... on AppSubscription {
        id
        status
        currentPeriodEnd
      }
    }
  }
`;

interface AppSubscriptionCreateData {
  appSubscriptionCreate: {
    appSubscription: { id: string } | null;
    confirmationUrl: string | null;
    userErrors: UserError[];
  };
}

interface AppSubscriptionCancelData {
  appSubscriptionCancel: {
    appSubscription: { id: string } | null;
    userErrors: UserError[];
  };
}

interface AppSubscriptionGetData {
  node: {
    id: string;
    status: string;
    currentPeriodEnd: string | null;
  } | null;
}

// `test: true` outside production — dev/development stores reject real charges,
// so this is what lets a subscription be approved during local testing.
function isTestCharge(): boolean {
  return process.env.NODE_ENV !== "production";
}

// Real implementation. All Admin GraphQL I/O goes through the `clientForShop`
// factory (#14). Production code paths obtain a client through
// `getBillingClientForShop`, so tests can mock this module.
export class ShopifyBillingClientImpl implements ShopifyBillingClient {
  constructor(private readonly opts: { readonly shopDomain: string }) {}

  // The factory keys off the internal shop CUID, but this client is built from
  // the myshopify domain (the Shopify session's `shop`). Resolve domain→id,
  // then build the client lazily (the factory is async; the constructor isn't).
  private async client() {
    const shop = await prisma.shop.findUnique({
      where: { shopifyDomain: this.opts.shopDomain },
      select: { id: true },
    });
    if (!shop) {
      throw new Error(
        `ShopifyBillingClientImpl: no Shop row for ${this.opts.shopDomain}`,
      );
    }
    return clientForShop(shop.id);
  }

  async subscriptionCreate(
    input: SubscriptionCreateInput,
  ): Promise<SubscriptionCreateResult> {
    const client = await this.client();
    const res = await client.mutate<AppSubscriptionCreateData>(
      APP_SUBSCRIPTION_CREATE,
      {
        name: input.name,
        returnUrl: input.returnUrl,
        test: isTestCharge(),
        ...(input.trialDays !== undefined ? { trialDays: input.trialDays } : {}),
        ...(input.replacementBehavior !== undefined
          ? { replacementBehavior: input.replacementBehavior }
          : {}),
        lineItems: input.lineItems,
      },
    );
    const payload = res.data.appSubscriptionCreate;
    return {
      subscriptionId: payload.appSubscription?.id ?? "",
      confirmationUrl: payload.confirmationUrl ?? "",
      userErrors: payload.userErrors,
    };
  }

  async subscriptionCancel(
    input: SubscriptionCancelInput,
  ): Promise<SubscriptionCancelResult> {
    const client = await this.client();
    const res = await client.mutate<AppSubscriptionCancelData>(
      APP_SUBSCRIPTION_CANCEL,
      { id: input.subscriptionId, prorate: false },
    );
    const payload = res.data.appSubscriptionCancel;
    return {
      subscriptionId: payload.appSubscription?.id ?? input.subscriptionId,
      userErrors: payload.userErrors,
    };
  }

  async getSubscription(
    input: GetSubscriptionInput,
  ): Promise<GetSubscriptionResult> {
    const client = await this.client();
    const res = await client.query<AppSubscriptionGetData>(APP_SUBSCRIPTION_GET, {
      id: input.subscriptionId,
    });
    const node = res.data.node;
    if (node === null) {
      throw new Error(
        `ShopifyBillingClientImpl.getSubscription: no AppSubscription for ${input.subscriptionId}`,
      );
    }
    const periodEnd = node.currentPeriodEnd
      ? new Date(node.currentPeriodEnd)
      : null;
    return {
      subscriptionId: node.id,
      status: node.status,
      currentPeriodEnd:
        periodEnd && !Number.isNaN(periodEnd.getTime()) ? periodEnd : null,
    };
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
