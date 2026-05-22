// Integration tests for cancelSubscription.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { cancelSubscription } from "../cancelSubscription";
import { NoActiveSubscriptionError } from "../errors";
import type { FakeBillingClient } from "../testFakes";
import { makeFakeBillingClient } from "../testFakes";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("cancelSubscription (integration)", () => {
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

  it("cancels via the billing client, flips status to CANCELLED, writes one audit row", async () => {
    const subId = "gid://shopify/AppSubscription/active";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
    });

    await cancelSubscription({
      shopId: shop.id,
      billingClient,
      db: prisma,
    });

    expect(billingClient.calls.subscriptionCancel).toHaveLength(1);
    expect(billingClient.calls.subscriptionCancel[0]!.subscriptionId).toBe(subId);

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("CANCELLED");

    const audits = await prisma.auditLog.findMany({ where: { shopId: shop.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe("subscription.cancelled");
  });

  it("a second call on an already-CANCELLED shop is a no-op: no extra audit row, no Shopify call", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "CANCELLED",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/already",
    });

    await cancelSubscription({
      shopId: shop.id,
      billingClient,
      db: prisma,
    });

    expect(billingClient.calls.subscriptionCancel).toHaveLength(0);
    const audits = await prisma.auditLog.findMany({ where: { shopId: shop.id } });
    expect(audits).toHaveLength(0);
  });

  it("throws NoActiveSubscriptionError when there is no shopifySubscriptionId at all", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    await expect(
      cancelSubscription({ shopId: shop.id, billingClient, db: prisma }),
    ).rejects.toBeInstanceOf(NoActiveSubscriptionError);
  });

  it("does not touch the credit ledger (historical credits remain visible)", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/has-credits",
    });
    await prisma.creditTransaction.create({
      data: { shopId: shop.id, delta: 10, reason: "WELCOME_GRANT" },
    });
    await cancelSubscription({ shopId: shop.id, billingClient, db: prisma });
    const txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    expect(txs).toHaveLength(1);
    expect(txs[0]!.reason).toBe("WELCOME_GRANT");
  });
});
