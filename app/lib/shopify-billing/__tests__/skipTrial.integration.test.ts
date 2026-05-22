// Integration tests for skipTrial — Path A (cancel-and-recreate, ADR 0007).
//
// Real Postgres + fake billing client. The function MUST NOT prematurely flip
// subscriptionStatus to ACTIVE — only the webhook handler does that on first
// charge confirmation.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { skipTrial } from "../skipTrial";
import {
  NoActiveSubscriptionError,
  SubscriptionAlreadyActiveError,
} from "../errors";
import { PrismaCreditTransactionRepository } from "../../credit-ledger/repository";
import type { FakeBillingClient } from "../testFakes";
import { makeFakeBillingClient } from "../testFakes";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("skipTrial (Path A: cancel-and-recreate)", () => {
  let prisma: PrismaClient;
  let ledger: PrismaCreditTransactionRepository;
  let billingClient: FakeBillingClient;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    await prisma.$connect();
    ledger = new PrismaCreditTransactionRepository(prisma);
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

  it("cancels old subscription then creates a new one without trialDays; status stays TRIAL until webhook confirms", async () => {
    const oldId = "gid://shopify/AppSubscription/trialing";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: oldId,
      trialEndsAt: new Date("2026-05-29T00:00:00Z"),
    });

    const res = await skipTrial({
      shopId: shop.id,
      returnUrl: "https://example.com/return",
      billingClient,
      db: prisma,
      ledger,
      now: new Date("2026-05-23T00:00:00Z"),
    });

    expect(res.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    expect(billingClient.calls.subscriptionCancel).toHaveLength(1);
    expect(billingClient.calls.subscriptionCancel[0]!.subscriptionId).toBe(oldId);
    expect(billingClient.calls.subscriptionCreate).toHaveLength(1);
    const create = billingClient.calls.subscriptionCreate[0]!;
    expect(create.trialDays).toBeUndefined();
    expect(create.name).toBe("DropShelf Starter");

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.shopifySubscriptionId).toBe(create.responseSubscriptionId);
    expect(reloaded.subscriptionStatus).toBe("TRIAL");

    const audits = await prisma.auditLog.findMany({ where: { shopId: shop.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe("subscription.skipped_trial");
  });

  it("throws NoActiveSubscriptionError when shop is NONE", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    await expect(
      skipTrial({
        shopId: shop.id,
        returnUrl: "https://example.com/return",
        billingClient,
        db: prisma,
        ledger,
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(NoActiveSubscriptionError);
    expect(billingClient.calls.subscriptionCancel).toHaveLength(0);
    expect(billingClient.calls.subscriptionCreate).toHaveLength(0);
  });

  it("throws NoActiveSubscriptionError when shop is CANCELLED", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "CANCELLED",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/cancelled",
    });
    await expect(
      skipTrial({
        shopId: shop.id,
        returnUrl: "https://example.com/return",
        billingClient,
        db: prisma,
        ledger,
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(NoActiveSubscriptionError);
  });

  it("throws NoActiveSubscriptionError when shop is PAST_DUE", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "PAST_DUE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/pastdue",
    });
    await expect(
      skipTrial({
        shopId: shop.id,
        returnUrl: "https://example.com/return",
        billingClient,
        db: prisma,
        ledger,
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(NoActiveSubscriptionError);
  });

  it("double-click defense: a second call within 60s of the first throws SubscriptionAlreadyActiveError", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/orig",
      trialEndsAt: new Date("2026-05-29T00:00:00Z"),
    });
    const t0 = new Date("2026-05-23T00:00:00Z");
    await skipTrial({
      shopId: shop.id,
      returnUrl: "https://example.com/return",
      billingClient,
      db: prisma,
      ledger,
      now: t0,
    });
    const t1 = new Date("2026-05-23T00:00:30Z"); // 30s later
    await expect(
      skipTrial({
        shopId: shop.id,
        returnUrl: "https://example.com/return",
        billingClient,
        db: prisma,
        ledger,
        now: t1,
      }),
    ).rejects.toBeInstanceOf(SubscriptionAlreadyActiveError);
    expect(billingClient.calls.subscriptionCreate).toHaveLength(1);
  });
});
