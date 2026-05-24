// Integration tests for POST /webhooks/app/subscriptions/update.
//
// The route verifies HMAC (via authenticate.webhook), parses the payload, and
// delegates to handleSubscriptionWebhook. Bad HMAC → 401, no DB writes.
//
// The real Shopify app_subscriptions/update payload carries NO current_period_end,
// so the route fetches it from the Admin API (billingClient.getSubscription).
// These tests feed the real payload shape (admin_graphql_api_id + status only)
// and inject a fake billing client to supply the period end.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";
import { getPlan } from "../../lib/pricing/plans";
import {
  makeFakeBillingClient,
  type FakeBillingClient,
} from "../../lib/shopify-billing/testFakes";

const authenticateWebhook = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    webhook: (request: Request) => authenticateWebhook(request),
  },
}));

// The route obtains the billing client via getBillingClientForShop. Mock the
// module so getSubscription returns a deterministic currentPeriodEnd instead of
// hitting Shopify. We re-export everything else (handleSubscriptionWebhook,
// PrismaCreditTransactionRepository wiring, types) from the real module.
const fakeBillingClient = vi.hoisted(
  () => ({ current: null as FakeBillingClient | null }),
);
vi.mock("../../lib/shopify-billing", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../lib/shopify-billing")>();
  return {
    ...actual,
    getBillingClientForShop: () => fakeBillingClient.current!,
  };
});

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

const PERIOD_END = new Date("2026-06-22T00:00:00Z");

function makeActivePayload(subId: string) {
  // Real Shopify shape: no current_period_end.
  return {
    shop: "test-shop.myshopify.com",
    payload: {
      app_subscription: {
        admin_graphql_api_id: subId,
        name: "DropShelf Starter",
        status: "ACTIVE",
      },
    },
    topic: "APP_SUBSCRIPTIONS_UPDATE",
  };
}

function postRequest() {
  return new Request(
    "https://example.com/webhooks/app/subscriptions/update",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
}

describe("POST /webhooks/app/subscriptions/update (integration)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    authenticateWebhook.mockReset();
    // Fresh fake billing client whose getSubscription returns PERIOD_END.
    fakeBillingClient.current = makeFakeBillingClient({
      defaultCurrentPeriodEnd: PERIOD_END,
    });
  });

  it("HMAC failure: returns 401 and writes nothing", async () => {
    const subId = "gid://shopify/AppSubscription/no-hmac";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
    });
    authenticateWebhook.mockImplementationOnce(() => {
      throw new Response(null, { status: 401 });
    });

    const { action } = await import("../webhooks.app.subscriptions.update");
    const res = await action({
      request: postRequest(),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(401);
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);
  });

  it("real payload (no current_period_end): grants PLAN_GRANT once", async () => {
    const subId = "gid://shopify/AppSubscription/ok";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
      trialEndsAt: null, // real-charge path → PLAN_GRANT unlocks
    });
    authenticateWebhook.mockResolvedValue(makeActivePayload(subId));

    const { action } = await import("../webhooks.app.subscriptions.update");
    const res = await action({
      request: postRequest(),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);

    // The route fetched currentPeriodEnd from the Admin API (fake), not the payload.
    expect(fakeBillingClient.current!.calls.getSubscription).toHaveLength(1);
    expect(
      fakeBillingClient.current!.calls.getSubscription[0]!.subscriptionId,
    ).toBe(subId);

    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(1);
    expect(planGrants[0]!.delta).toBe(getPlan("STARTER").monthlyCreditAllotment);

    const welcomeGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "WELCOME_GRANT" },
    });
    expect(welcomeGrants).toHaveLength(1);

    // currentPeriodEnd was persisted from the Admin API fetch.
    const updated = await prisma.shop.findUniqueOrThrow({
      where: { id: shop.id },
    });
    expect(updated.currentPeriodEnd?.getTime()).toBe(PERIOD_END.getTime());
    expect(updated.subscriptionStatus).toBe("ACTIVE");
  });

  it("replay: a second delivery of the same payload writes no new PLAN_GRANT", async () => {
    const subId = "gid://shopify/AppSubscription/replay";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
      trialEndsAt: null,
    });
    authenticateWebhook.mockResolvedValue(makeActivePayload(subId));

    const { action } = await import("../webhooks.app.subscriptions.update");
    const post = () =>
      action({
        request: postRequest(),
        params: {},
        context: {},
      } as Parameters<typeof action>[0]);
    await post();
    await post();
    await post();

    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(1);

    const welcomeGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "WELCOME_GRANT" },
    });
    expect(welcomeGrants).toHaveLength(1);
  });

  it("unknown subscription id: acks 200, no getSubscription fetch fallout, no writes", async () => {
    // A shop with a DIFFERENT stored id than the webhook's — the join misses.
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/stored",
      trialEndsAt: null,
    });
    authenticateWebhook.mockResolvedValue(
      makeActivePayload("gid://shopify/AppSubscription/different"),
    );

    const { action } = await import("../webhooks.app.subscriptions.update");
    const res = await action({
      request: postRequest(),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);
  });

  it("malformed payload (missing admin_graphql_api_id): acks 200, no fetch, no writes", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
      trialEndsAt: null,
    });
    authenticateWebhook.mockResolvedValue({
      shop: "test-shop.myshopify.com",
      payload: { app_subscription: { status: "ACTIVE" } },
      topic: "APP_SUBSCRIPTIONS_UPDATE",
    });

    const { action } = await import("../webhooks.app.subscriptions.update");
    const res = await action({
      request: postRequest(),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    expect(fakeBillingClient.current!.calls.getSubscription).toHaveLength(0);
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);
  });
});
