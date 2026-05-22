// Integration tests for POST /webhooks/app/uninstalled.
//
// For issue #10's scope: sets Shop.subscriptionStatus = CANCELLED on uninstall.
// Full GDPR deletion of shop data is #25 — not in scope here.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";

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

describe("POST /webhooks/app/uninstalled (integration)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop", "Session" RESTART IDENTITY CASCADE',
    );
    authenticateWebhook.mockReset();
  });

  it("flips subscriptionStatus to CANCELLED and writes one audit row", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    authenticateWebhook.mockResolvedValueOnce({
      shop: shop.shopifyDomain,
      session: null,
      topic: "APP_UNINSTALLED",
      payload: {},
    });

    const { action } = await import("../webhooks.app.uninstalled");
    const res = await action({
      request: new Request("https://example.com/webhooks/app/uninstalled", {
        method: "POST",
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("CANCELLED");
    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.cancelled" },
    });
    expect(audits).toHaveLength(1);
  });

  it("a second uninstall delivery is a no-op (one audit row total)", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    authenticateWebhook.mockResolvedValue({
      shop: shop.shopifyDomain,
      session: null,
      topic: "APP_UNINSTALLED",
      payload: {},
    });
    const { action } = await import("../webhooks.app.uninstalled");
    const req = () =>
      action({
        request: new Request("https://example.com/webhooks/app/uninstalled", {
          method: "POST",
        }),
        params: {},
        context: {},
      } as Parameters<typeof action>[0]);
    await req();
    await req();
    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.cancelled" },
    });
    expect(audits).toHaveLength(1);
  });
});
