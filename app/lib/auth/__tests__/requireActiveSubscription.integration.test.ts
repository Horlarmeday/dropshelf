// Integration tests for requireActiveSubscription — the guard wrapped by
// every authenticated /app/* loader. Branches by Shop.subscriptionStatus.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { requireActiveSubscription } from "../requireActiveSubscription";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("requireActiveSubscription (integration)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
  });

  async function call(shopDomain: string): Promise<
    { status: "ok"; shop: { id: string; subscriptionStatus: string } } | Response
  > {
    try {
      return await requireActiveSubscription({ shopDomain, db: prisma });
    } catch (err) {
      if (err instanceof Response) return err;
      throw err;
    }
  }

  it("NONE: throws redirect to /app/onboarding/plan-picker", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    const res = (await call(shop.shopifyDomain)) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/onboarding/plan-picker");
  });

  it("TRIAL: passes through and returns shop context", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    const res = await call(shop.shopifyDomain);
    expect(res).not.toBeInstanceOf(Response);
    expect(res).toMatchObject({
      status: "ok",
      shop: { subscriptionStatus: "TRIAL" },
    });
  });

  it("ACTIVE: passes through and returns shop context", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    const res = await call(shop.shopifyDomain);
    expect(res).not.toBeInstanceOf(Response);
    expect(res).toMatchObject({
      status: "ok",
      shop: { subscriptionStatus: "ACTIVE" },
    });
  });

  it("PAST_DUE: throws redirect to /app/onboarding/reactivate", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "PAST_DUE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    const res = (await call(shop.shopifyDomain)) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/onboarding/reactivate");
  });

  it("CANCELLED: throws redirect to /app/onboarding/reactivate", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "CANCELLED",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    const res = (await call(shop.shopifyDomain)) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/app/onboarding/reactivate");
  });

  it("does not redirect away from the plan-picker route even when status=NONE", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    const res = await requireActiveSubscription({
      shopDomain: shop.shopifyDomain,
      db: prisma,
      currentPath: "/app/onboarding/plan-picker",
    });
    expect(res).toMatchObject({
      status: "ok",
      shop: { subscriptionStatus: "NONE" },
    });
  });

  it("does not redirect away from the reactivate route even when status=CANCELLED", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "CANCELLED",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/x",
    });
    const res = await requireActiveSubscription({
      shopDomain: shop.shopifyDomain,
      db: prisma,
      currentPath: "/app/onboarding/reactivate",
    });
    expect(res).toMatchObject({
      status: "ok",
      shop: { subscriptionStatus: "CANCELLED" },
    });
  });

  it("preserves currentSearch on the redirect Location so session-token params survive", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    const search = "?embedded=1&host=abc&id_token=xyz&shop=dropshelf-ai.myshopify.com";
    let thrown: Response | null = null;
    try {
      await requireActiveSubscription({
        shopDomain: shop.shopifyDomain,
        db: prisma,
        currentPath: "/app",
        currentSearch: search,
      });
    } catch (err) {
      if (err instanceof Response) thrown = err;
      else throw err;
    }
    expect(thrown).not.toBeNull();
    expect(thrown!.status).toBe(302);
    expect(thrown!.headers.get("Location")).toBe(
      `/app/onboarding/plan-picker${search}`,
    );
  });
});
