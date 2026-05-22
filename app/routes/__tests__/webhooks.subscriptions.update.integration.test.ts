// Integration tests for POST /webhooks/app/subscriptions/update.
//
// The route verifies HMAC (via authenticate.webhook), parses the payload, and
// delegates to handleSubscriptionWebhook. Bad HMAC → 401, no DB writes.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";
import { getPlan } from "../../lib/pricing/plans";

const authenticateWebhook = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    webhook: (request: Request) => authenticateWebhook(request),
  },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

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
      request: new Request("https://example.com/webhooks/app/subscriptions/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(401);
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);
  });

  it("HMAC success: parses payload and grants PLAN_GRANT once", async () => {
    const subId = "gid://shopify/AppSubscription/ok";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
    });
    authenticateWebhook.mockResolvedValue({
      shop: shop.shopifyDomain,
      payload: {
        app_subscription: {
          admin_graphql_api_id: subId,
          status: "ACTIVE",
          current_period_end: "2026-06-22T00:00:00Z",
        },
      },
      topic: "APP_SUBSCRIPTIONS_UPDATE",
    });

    const { action } = await import("../webhooks.app.subscriptions.update");
    const res = await action({
      request: new Request("https://example.com/webhooks/app/subscriptions/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(1);
    expect(planGrants[0]!.delta).toBe(getPlan("STARTER").monthlyCreditAllotment);
  });

  it("replay: a second delivery of the same payload writes no new PLAN_GRANT", async () => {
    const subId = "gid://shopify/AppSubscription/replay";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
    });
    authenticateWebhook.mockResolvedValue({
      shop: shop.shopifyDomain,
      payload: {
        app_subscription: {
          admin_graphql_api_id: subId,
          status: "ACTIVE",
          current_period_end: "2026-06-22T00:00:00Z",
        },
      },
      topic: "APP_SUBSCRIPTIONS_UPDATE",
    });

    const { action } = await import("../webhooks.app.subscriptions.update");
    const post = () =>
      action({
        request: new Request(
          "https://example.com/webhooks/app/subscriptions/update",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          },
        ),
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
  });
});
