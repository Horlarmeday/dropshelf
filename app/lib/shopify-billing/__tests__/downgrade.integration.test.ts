// Integration tests for the DOWNGRADE QUEUE (issue #22).
//
// Real Postgres + real Credit Ledger. A downgrade is queued for the next
// billing cycle: it persists `Shop.scheduledPlanTier` (effective date =
// `Shop.currentPeriodEnd`), audits the SCHEDULING (NOT a plan_changed — the
// change hasn't happened), writes NO ledger row, does NO mid-cycle clawback,
// and is cancellable before the period end. Idempotent.
//
// The downgrade-EFFECTING ops job (which would call recordPlanChange with
// trigger "downgrade_effected" at period end) is a LATER slice and is NOT
// exercised here.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { scheduleDowngrade } from "../scheduleDowngrade";
import { cancelScheduledDowngrade } from "../cancelScheduledDowngrade";
import { IllegalDowngradeError } from "../../credit-ledger/errors";
import { PrismaCreditTransactionRepository } from "../../credit-ledger/repository";
import { computeBalance } from "../../credit-ledger/computeBalance";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const PERIOD_END = new Date("2026-07-15T00:00:00Z");

describe("downgrade queue (#22)", () => {
  let prisma: PrismaClient;
  let ledger: PrismaCreditTransactionRepository;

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
  });

  async function seedGrowthShop() {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "GROWTH",
      shopifySubscriptionId: "gid://shopify/AppSubscription/g",
      currentPeriodEnd: PERIOD_END,
      creditBalanceCache: 1800,
    });
    await ledger.insertTransaction({
      shopId: shop.id,
      delta: 1800,
      reason: "PLAN_GRANT",
      metadata: { tier: "GROWTH" },
    });
    await ledger.writeBalanceCache(shop.id, 1800);
    return shop;
  }

  it("Growth→Starter queues with effective date = currentPeriodEnd, no grant, no clawback, planTier unchanged", async () => {
    const shop = await seedGrowthShop();
    const before = await computeBalance(ledger, shop.id);

    const result = await scheduleDowngrade({
      shopId: shop.id,
      toTier: "STARTER",
      db: prisma,
      now: new Date("2026-07-01T00:00:00Z"),
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.scheduledPlanTier).toBe("STARTER");
    // planTier unchanged until period end.
    expect(reloaded.planTier).toBe("GROWTH");

    // The effective date the UI shows is currentPeriodEnd.
    expect(result.effectiveAt.getTime()).toBe(PERIOD_END.getTime());

    // No new CreditTransaction row at all (no grant, no clawback).
    const txnsAfter = await prisma.creditTransaction.count({ where: { shopId: shop.id } });
    expect(txnsAfter).toBe(1); // just the seeded grant
    const after = await computeBalance(ledger, shop.id);
    expect(after).toBe(before);
  });

  it("audits subscription.downgrade_scheduled, NOT plan_changed", async () => {
    const shop = await seedGrowthShop();

    await scheduleDowngrade({
      shopId: shop.id,
      toTier: "STARTER",
      db: prisma,
      now: new Date("2026-07-01T00:00:00Z"),
    });

    const scheduled = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.downgrade_scheduled" },
    });
    expect(scheduled).toHaveLength(1);
    const meta = scheduled[0]!.metadata as Record<string, unknown>;
    expect(meta.fromTier).toBe("GROWTH");
    expect(meta.toTier).toBe("STARTER");

    const planChanged = await prisma.auditLog.count({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(planChanged).toBe(0);
  });

  it("cancel before period end clears scheduledPlanTier, balance unchanged, audits downgrade_cancelled", async () => {
    const shop = await seedGrowthShop();
    await scheduleDowngrade({
      shopId: shop.id,
      toTier: "STARTER",
      db: prisma,
      now: new Date("2026-07-01T00:00:00Z"),
    });
    const before = await computeBalance(ledger, shop.id);

    await cancelScheduledDowngrade({
      shopId: shop.id,
      db: prisma,
      now: new Date("2026-07-02T00:00:00Z"),
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.scheduledPlanTier).toBeNull();
    const after = await computeBalance(ledger, shop.id);
    expect(after).toBe(before);

    const cancelled = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.downgrade_cancelled" },
    });
    expect(cancelled).toHaveLength(1);
  });

  it("idempotent scheduling: scheduling the same downgrade twice does not write two audit rows or corrupt state", async () => {
    const shop = await seedGrowthShop();
    const args = {
      shopId: shop.id,
      toTier: "STARTER" as const,
      db: prisma,
      now: new Date("2026-07-01T00:00:00Z"),
    };
    await scheduleDowngrade(args);
    await scheduleDowngrade(args);

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.scheduledPlanTier).toBe("STARTER");

    const scheduled = await prisma.auditLog.count({
      where: { shopId: shop.id, action: "subscription.downgrade_scheduled" },
    });
    expect(scheduled).toBe(1);
  });

  it("rejects an illegal 'downgrade' to a HIGHER tier (that's an upgrade)", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/s",
      currentPeriodEnd: PERIOD_END,
    });

    await expect(
      scheduleDowngrade({
        shopId: shop.id,
        toTier: "GROWTH",
        db: prisma,
        now: new Date("2026-07-01T00:00:00Z"),
      }),
    ).rejects.toBeInstanceOf(IllegalDowngradeError);

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.scheduledPlanTier).toBeNull();
  });

  it("rejects a same-tier 'downgrade' (no-op tier change)", async () => {
    const shop = await seedGrowthShop();
    await expect(
      scheduleDowngrade({
        shopId: shop.id,
        toTier: "GROWTH",
        db: prisma,
        now: new Date("2026-07-01T00:00:00Z"),
      }),
    ).rejects.toBeInstanceOf(IllegalDowngradeError);
  });
});
