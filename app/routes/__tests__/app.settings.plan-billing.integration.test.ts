// Route-level tests for the Settings Plan & Billing surface (issue #22,
// tdd:test-after — lock behavior after the shape stabilized).
//
// Covers the loader's planBilling block (numbers from getPlan, not copied) and
// the four action routes: upgrade returns a confirmationUrl + sends STANDARD;
// downgrade persists scheduledPlanTier; cancel clears it; cap-exceeded surfaces
// a redirect URL rather than a dead error.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../lib/test/factories";
import { getPlan } from "../../lib/pricing/plans";
import type { FakeBillingClient } from "../../lib/shopify-billing/testFakes";

const authenticateAdmin = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

// One shared fake so a test can inspect calls / seed userErrors.
const fakeHolder = vi.hoisted(() => ({ fake: null as FakeBillingClient | null }));
vi.mock("../../lib/shopify-billing/billingClient", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../lib/shopify-billing/billingClient")
  >();
  return {
    ...actual,
    getBillingClientForShop: () => fakeHolder.fake!,
  };
});

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

async function freshFake(): Promise<FakeBillingClient> {
  const { makeFakeBillingClient } = await import(
    "../../lib/shopify-billing/testFakes"
  );
  const fake = makeFakeBillingClient();
  fakeHolder.fake = fake;
  return fake;
}

describe("Settings Plan & Billing routes (#22)", () => {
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
    await freshFake();
  });

  it("loader returns the Plan & Billing block with numbers from getPlan", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "GROWTH",
      creditBalanceCache: 1800,
      currentPeriodEnd: new Date("2026-07-15T00:00:00Z"),
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { loader } = await import("../app.settings._index");
    const data = (await loader({
      request: new Request("https://example.com/app/settings"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0])) as {
      planBilling: {
        plan: { monthlyPriceCents: number; monthlyCreditAllotment: number };
        subscriptionStatus: string;
        creditBalance: number;
        scheduledPlanTier: string | null;
        overage: { overageRateCents: number };
        upgradeTiers: { tier: string }[];
        downgradeTiers: { tier: string }[];
      };
    };

    const pb = data.planBilling;
    expect(pb.plan.monthlyPriceCents).toBe(getPlan("GROWTH").monthlyPriceCents);
    expect(pb.plan.monthlyCreditAllotment).toBe(
      getPlan("GROWTH").monthlyCreditAllotment,
    );
    expect(pb.subscriptionStatus).toBe("ACTIVE");
    expect(pb.creditBalance).toBe(1800);
    expect(pb.scheduledPlanTier).toBeNull();
    expect(pb.overage.overageRateCents).toBe(getPlan("GROWTH").overageRateCents);
    // Growth: upgrade to SCALE, downgrade to STARTER.
    expect(pb.upgradeTiers.map((p) => p.tier)).toEqual(["SCALE"]);
    expect(pb.downgradeTiers.map((p) => p.tier)).toEqual(["STARTER"]);
  });

  it("upgrade action returns confirmationUrl and sends replacementBehavior STANDARD; no grant at initiation", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.subscription.upgrade");
    const form = new FormData();
    form.set("tier", "GROWTH");
    const res = (await action({
      request: new Request("https://example.com/app/subscription/upgrade", {
        method: "POST",
        body: form,
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0])) as Response;

    const body = (await res.json()) as { confirmationUrl?: string };
    expect(body.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    expect(fakeHolder.fake!.calls.subscriptionCreate).toHaveLength(1);
    expect(
      fakeHolder.fake!.calls.subscriptionCreate[0]!.replacementBehavior,
    ).toBe("STANDARD");

    const grants = await prisma.creditTransaction.count({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(grants).toBe(0);
  });

  it("downgrade action persists scheduledPlanTier and returns success", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "GROWTH",
      shopifySubscriptionId: "gid://shopify/AppSubscription/g",
      currentPeriodEnd: new Date("2026-07-15T00:00:00Z"),
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.subscription.downgrade");
    const form = new FormData();
    form.set("tier", "STARTER");
    const res = (await action({
      request: new Request("https://example.com/app/subscription/downgrade", {
        method: "POST",
        body: form,
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0])) as Response;

    const body = (await res.json()) as { ok?: boolean; scheduledPlanTier?: string };
    expect(body.ok).toBe(true);
    expect(body.scheduledPlanTier).toBe("STARTER");
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.scheduledPlanTier).toBe("STARTER");
    expect(reloaded.planTier).toBe("GROWTH");
  });

  it("cancel-downgrade action clears scheduledPlanTier", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "GROWTH",
      shopifySubscriptionId: "gid://shopify/AppSubscription/g",
      currentPeriodEnd: new Date("2026-07-15T00:00:00Z"),
      scheduledPlanTier: "STARTER",
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.subscription.cancel-downgrade");
    const res = (await action({
      request: new Request(
        "https://example.com/app/subscription/cancel-downgrade",
        { method: "POST" },
      ),
      params: {},
      context: {},
    } as Parameters<typeof action>[0])) as Response;

    const body = (await res.json()) as { ok?: boolean };
    expect(body.ok).toBe(true);
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.scheduledPlanTier).toBeNull();
  });

  it("cap-exceeded → upgrade action surfaces a confirmationUrl (redirect), not a dead error", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    // Make the fake return a cap-exceeded userError (with a still-usable
    // confirmationUrl, which is the cap-raise approval page).
    const fake = fakeHolder.fake!;
    const original = fake.subscriptionCreate.bind(fake);
    fake.subscriptionCreate = async (input) => {
      const r = await original(input);
      return {
        ...r,
        userErrors: [
          {
            field: ["lineItems", "0", "plan", "appRecurringPricingDetails", "cappedAmount"],
            message: "The capped amount must be greater than the price.",
          },
        ],
      };
    };

    const { action } = await import("../app.subscription.upgrade");
    const form = new FormData();
    form.set("tier", "GROWTH");
    const res = (await action({
      request: new Request("https://example.com/app/subscription/upgrade", {
        method: "POST",
        body: form,
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0])) as Response;

    const body = (await res.json()) as { confirmationUrl?: string; error?: string };
    expect(body.error).toBeUndefined();
    expect(body.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
  });

  it("upgrade-return loader finalizes the upgrade and redirects to /app/settings", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    // The fake's getSubscription defaults to ACTIVE, so the charge validates.
    const { loader } = await import("../app.subscription.upgrade-return");
    const res = (await loader({
      request: new Request(
        "https://example.com/app/subscription/upgrade-return?charge_id=999&toTier=GROWTH",
      ),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0])) as Response;

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/settings");

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.planTier).toBe("GROWTH");
    const grant = await prisma.creditTransaction.findFirst({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(grant?.delta).toBe(
      getPlan("GROWTH").monthlyCreditAllotment -
        getPlan("STARTER").monthlyCreditAllotment,
    );
    const audit = await prisma.auditLog.count({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(audit).toBe(1);
  });
});
