// Integration tests for POST /app/subscription/skip-trial.
//
// The visible button lives on the Drops list (per #20). This route is just the
// action endpoint that kicks off the skip-trial conversion and returns the
// Shopify confirmation URL.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";

const authenticateAdmin = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

vi.mock("../../lib/shopify-billing/billingClient", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../lib/shopify-billing/billingClient")
  >();
  const { makeFakeBillingClient } = await import(
    "../../lib/shopify-billing/testFakes"
  );
  const fake = makeFakeBillingClient();
  return {
    ...actual,
    getBillingClientForShop: () => fake,
  };
});

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

describe("POST /app/subscription/skip-trial (integration)", () => {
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

  it("happy path: trialing shop posts here, kicks off skip-trial, returns confirmation URL as data", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/trialing",
      trialEndsAt: new Date("2026-05-29T00:00:00Z"),
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.subscription.skip-trial");
    const res = await action({
      request: new Request("https://example.com/app/subscription/skip-trial", {
        method: "POST",
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    // Returns the confirmation URL as data (not a 302) so the client can break
    // out of the embedded iframe via App Bridge. See useBillingRedirect.
    expect(res).not.toBeInstanceOf(Response);
    const data = res as { confirmationUrl: string };
    expect(data.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.skipped_trial" },
    });
    expect(audits).toHaveLength(1);
  });

  it("non-trialing shop: returns 400 (no-op)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const { action } = await import("../app.subscription.skip-trial");
    const res = await action({
      request: new Request("https://example.com/app/subscription/skip-trial", {
        method: "POST",
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(400);
  });
});
