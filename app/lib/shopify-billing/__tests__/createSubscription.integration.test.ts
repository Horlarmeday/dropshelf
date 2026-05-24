// Integration tests for createSubscription (issue #10).
//
// Real Postgres, fake billing client. The wrapper persists Shop fields and
// returns the Shopify confirmation URL. Plan numbers come from
// app/lib/pricing/plans.ts — no hard-coded cents here.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { createSubscription } from "../createSubscription";
import { SubscriptionAlreadyActiveError } from "../errors";
import type { FakeBillingClient } from "../testFakes";
import { makeFakeBillingClient } from "../testFakes";
import { getPlan } from "../../pricing/plans";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("createSubscription (integration)", () => {
  let prisma: PrismaClient;
  let billingClient: FakeBillingClient;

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
    billingClient = makeFakeBillingClient();
  });

  it("STARTER with trial: calls subscriptionCreate with trialDays:7 and the documented cappedAmount, leaving status NONE until webhook approval", async () => {
    const shop = await makeShop(prisma);
    const now = new Date("2026-05-22T12:00:00Z");

    const res = await createSubscription({
      shopId: shop.id,
      planTier: "STARTER",
      withTrial: true,
      returnUrl: "https://example.myshopify.com/app/onboarding/return",
      billingClient,
      db: prisma,
      now,
    });

    expect(res.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    const call = billingClient.calls.subscriptionCreate[0];
    expect(call).toBeDefined();
    expect(call!.name).toBe("DropShelf Starter");
    expect(call!.trialDays).toBe(7);
    expect(call!.returnUrl).toBe(
      "https://example.myshopify.com/app/onboarding/return",
    );
    // cappedAmount = monthlyPriceCents + (2 × allotment) × overageRateCents.
    const starter = getPlan("STARTER");
    const expectedCap =
      starter.monthlyPriceCents +
      2 * starter.monthlyCreditAllotment * starter.overageRateCents;
    expect(call!.cappedAmountCents).toBe(expectedCap);
    expect(call!.lineItems[0]!.plan.appRecurringPricingDetails.price.amount).toBe(
      starter.monthlyPriceCents / 100,
    );
    expect(call!.lineItems[0]!.plan.appRecurringPricingDetails.price.currencyCode).toBe(
      "USD",
    );
    expect(call!.lineItems[0]!.plan.appRecurringPricingDetails.interval).toBe(
      "EVERY_30_DAYS",
    );

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.shopifySubscriptionId).toBe(call!.responseSubscriptionId);
    expect(reloaded.planTier).toBe("STARTER");
    // The subscription Shopify just created is PENDING approval. createSubscription
    // must NOT grant a passing status — the shop stays NONE (blocked by
    // requireActiveSubscription) until the app/subscriptions/update webhook
    // confirms approval. Persisting TRIAL here was the premature-access bug.
    expect(reloaded.subscriptionStatus).toBe("NONE");
    expect(reloaded.cappedAmountCents).toBe(expectedCap);
    expect(reloaded.trialEndsAt?.toISOString()).toBe("2026-05-29T12:00:00.000Z");
  });

  it("GROWTH with trial: uses Growth plan numbers", async () => {
    const shop = await makeShop(prisma);
    const res = await createSubscription({
      shopId: shop.id,
      planTier: "GROWTH",
      withTrial: true,
      returnUrl: "https://example.com/return",
      billingClient,
      db: prisma,
      now: new Date("2026-05-22T00:00:00Z"),
    });
    expect(res.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    const growth = getPlan("GROWTH");
    const expectedCap =
      growth.monthlyPriceCents +
      2 * growth.monthlyCreditAllotment * growth.overageRateCents;
    const call = billingClient.calls.subscriptionCreate[0]!;
    expect(call.name).toBe("DropShelf Growth");
    expect(call.cappedAmountCents).toBe(expectedCap);
    expect(call.lineItems[0]!.plan.appRecurringPricingDetails.price.amount).toBe(
      growth.monthlyPriceCents / 100,
    );
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.planTier).toBe("GROWTH");
    expect(reloaded.cappedAmountCents).toBe(expectedCap);
  });

  it("SCALE with trial: uses Scale plan numbers", async () => {
    const shop = await makeShop(prisma);
    await createSubscription({
      shopId: shop.id,
      planTier: "SCALE",
      withTrial: true,
      returnUrl: "https://example.com/return",
      billingClient,
      db: prisma,
      now: new Date("2026-05-22T00:00:00Z"),
    });
    const scale = getPlan("SCALE");
    const expectedCap =
      scale.monthlyPriceCents +
      2 * scale.monthlyCreditAllotment * scale.overageRateCents;
    const call = billingClient.calls.subscriptionCreate[0]!;
    expect(call.name).toBe("DropShelf Scale");
    expect(call.cappedAmountCents).toBe(expectedCap);
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.planTier).toBe("SCALE");
    expect(reloaded.cappedAmountCents).toBe(expectedCap);
  });

  it("withTrial=false: omits trialDays and leaves subscriptionStatus NONE until webhook flips ACTIVE", async () => {
    const shop = await makeShop(prisma);
    await createSubscription({
      shopId: shop.id,
      planTier: "STARTER",
      withTrial: false,
      returnUrl: "https://example.com/return",
      billingClient,
      db: prisma,
      now: new Date("2026-05-22T00:00:00Z"),
    });
    const call = billingClient.calls.subscriptionCreate[0]!;
    expect(call.trialDays).toBeUndefined();
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("NONE");
    expect(reloaded.trialEndsAt).toBeNull();
    expect(reloaded.planTier).toBe("STARTER");
    expect(reloaded.shopifySubscriptionId).toBe(call.responseSubscriptionId);
  });

  it("throws SubscriptionAlreadyActiveError when the shop already has an ACTIVE subscription", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/already",
    });
    await expect(
      createSubscription({
        shopId: shop.id,
        planTier: "GROWTH",
        withTrial: true,
        returnUrl: "https://example.com/return",
        billingClient,
        db: prisma,
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(SubscriptionAlreadyActiveError);
    expect(billingClient.calls.subscriptionCreate).toHaveLength(0);
  });

  it("throws SubscriptionAlreadyActiveError when the shop is already in TRIAL", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/trialing",
    });
    await expect(
      createSubscription({
        shopId: shop.id,
        planTier: "STARTER",
        withTrial: true,
        returnUrl: "https://example.com/return",
        billingClient,
        db: prisma,
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(SubscriptionAlreadyActiveError);
  });
});
