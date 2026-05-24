// Integration tests for /app/onboarding/plan-picker.
//
// Loader exposes the three plan tiers from the pricing registry (no hard-coded
// numbers). Action posts `tier=STARTER` (etc.), invokes createSubscription,
// and redirects to the Shopify confirmation URL.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";
import { getPlan } from "../../lib/pricing/plans";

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

describe("/app/onboarding/plan-picker (integration)", () => {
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

  it("loader returns the three plan tiers verbatim from getPlan(...)", async () => {
    const { loader } = await import("../app.onboarding.plan-picker");
    const data = (await loader()) as { plans: ReturnType<typeof getPlan>[] };

    expect(data.plans).toHaveLength(3);
    const starter = data.plans.find((p) => p.tier === "STARTER")!;
    expect(starter).toEqual(getPlan("STARTER"));
    const growth = data.plans.find((p) => p.tier === "GROWTH")!;
    expect(growth).toEqual(getPlan("GROWTH"));
    const scale = data.plans.find((p) => p.tier === "SCALE")!;
    expect(scale).toEqual(getPlan("SCALE"));
  });

  it("loader does not call authenticate.admin (parent route is the auth boundary)", async () => {
    const { loader } = await import("../app.onboarding.plan-picker");
    await loader();
    expect(authenticateAdmin).not.toHaveBeenCalled();
  });

  it("action with tier=STARTER calls createSubscription({ withTrial:true }) and returns confirmationUrl as data", async () => {
    const shop = await makeShop(prisma);
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.onboarding.plan-picker");
    const form = new FormData();
    form.set("tier", "STARTER");
    const res = await action({
      request: new Request(
        "https://example.com/app/onboarding/plan-picker",
        { method: "POST", body: form },
      ),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    // The action returns the confirmation URL as data (not a 302) so the
    // client can break out of the embedded iframe via App Bridge — admin URLs
    // can't render inside the iframe. See useBillingRedirect.
    expect(res).not.toBeInstanceOf(Response);
    const data = res as { confirmationUrl: string };
    expect(data.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    // The subscription is created but PENDING approval on Shopify. The shop must
    // stay NONE (blocked by requireActiveSubscription) so a merchant who bounces
    // back without approving cannot reach /app/*. Status only becomes TRIAL/ACTIVE
    // once the app/subscriptions/update webhook confirms approval.
    expect(reloaded.subscriptionStatus).toBe("NONE");
    expect(reloaded.planTier).toBe("STARTER");
    expect(reloaded.shopifySubscriptionId).not.toBeNull();
  });

  it("action with an invalid tier returns 400", async () => {
    const shop = await makeShop(prisma);
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.onboarding.plan-picker");
    const form = new FormData();
    form.set("tier", "NOT_A_TIER");
    const res = await action({
      request: new Request(
        "https://example.com/app/onboarding/plan-picker",
        { method: "POST", body: form },
      ),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(400);
  });

  it("action returns 400 when the shop is unknown", async () => {
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: "nonexistent.myshopify.com" },
    });
    const { action } = await import("../app.onboarding.plan-picker");
    const form = new FormData();
    form.set("tier", "STARTER");
    const res = await action({
      request: new Request(
        "https://example.com/app/onboarding/plan-picker",
        { method: "POST", body: form },
      ),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(400);
  });
});
