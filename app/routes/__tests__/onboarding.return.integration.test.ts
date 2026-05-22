// Integration tests for /app/onboarding/return — the post-Shopify-approval
// landing page. Issues WELCOME_GRANT +10 once, writes an audit row, redirects
// to /app/drops. Shopify retries the callback; we MUST be idempotent.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";

const authenticateAdmin = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

describe("/app/onboarding/return (integration)", () => {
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
    authenticateAdmin.mockReset();
  });

  it("first return: writes one WELCOME_GRANT +10, one audit row, redirects to /app/drops", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { loader } = await import("../app.onboarding.return");
    const res = await loader({
      request: new Request(
        "https://example.com/app/onboarding/return?charge_id=123",
      ),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/drops");

    const txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    expect(txs).toHaveLength(1);
    expect(txs[0]!.reason).toBe("WELCOME_GRANT");
    expect(txs[0]!.delta).toBe(10);

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.approved" },
    });
    expect(audits).toHaveLength(1);

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("TRIAL");
  });

  it("Shopify retry: a second hit writes no new ledger row, no new audit row, still redirects", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    authenticateAdmin.mockResolvedValue({
      session: { shop: shop.shopifyDomain },
    });

    const { loader } = await import("../app.onboarding.return");
    const url = "https://example.com/app/onboarding/return?charge_id=123";
    await loader({
      request: new Request(url),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    const second = await loader({
      request: new Request(url),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);

    expect(second.status).toBe(302);
    expect(second.headers.get("Location")).toBe("/app/drops");

    const txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    expect(txs).toHaveLength(1);
    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.approved" },
    });
    expect(audits).toHaveLength(1);
  });

  it("missing charge_id query param returns 400 with no DB writes", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const { loader } = await import("../app.onboarding.return");
    const res = await loader({
      request: new Request("https://example.com/app/onboarding/return"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(res.status).toBe(400);
    const txs = await prisma.creditTransaction.count({ where: { shopId: shop.id } });
    expect(txs).toBe(0);
  });

  it("shop already ACTIVE: no welcome grant fires (idempotent at the ledger level), still redirects", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    await prisma.creditTransaction.create({
      data: { shopId: shop.id, delta: 10, reason: "WELCOME_GRANT" },
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const { loader } = await import("../app.onboarding.return");
    const res = await loader({
      request: new Request("https://example.com/app/onboarding/return?charge_id=999"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(res.status).toBe(302);
    const welcomeGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "WELCOME_GRANT" },
    });
    expect(welcomeGrants).toHaveLength(1);
  });
});
