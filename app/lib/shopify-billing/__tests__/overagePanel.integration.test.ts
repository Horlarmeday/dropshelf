// Integration tests for the LIVE OVERAGE PANEL projection (issue #22, Option A).
//
// Read-only projection over already-debited photos. "Current period" is the
// window since the latest PLAN_GRANT row (the last monthlyReset / period start).
// overagePhotos = max(0, BG_REMOVAL_DEBIT count in the current period − the
// tier's monthly allotment); cost = overagePhotos × getPlan(tier).overageRateCents.
//
// This is the same arithmetic previewOverage uses, applied to debits that have
// ALREADY happened — so it can't drift from #27's daily aggregation, which uses
// the same numbers. No writes.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { computeOveragePanel } from "../overagePanel";
import { PrismaCreditTransactionRepository } from "../../credit-ledger/repository";
import { getPlan } from "../../pricing/plans";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("computeOveragePanel (#22, Option A)", () => {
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

  // Helper: insert a PLAN_GRANT marking the period start, then `debits`
  // BG_REMOVAL_DEBIT rows after it.
  async function seedPeriod(
    shopId: string,
    tier: "STARTER" | "GROWTH" | "SCALE",
    debits: number,
    periodStart: Date,
  ): Promise<void> {
    await prisma.creditTransaction.create({
      data: {
        shopId,
        delta: getPlan(tier).monthlyCreditAllotment,
        reason: "PLAN_GRANT",
        metadata: { tier },
        createdAt: periodStart,
      },
    });
    for (let i = 0; i < debits; i += 1) {
      await prisma.creditTransaction.create({
        data: {
          shopId,
          delta: -1,
          reason: "BG_REMOVAL_DEBIT",
          createdAt: new Date(periodStart.getTime() + (i + 1) * 1000),
        },
      });
    }
  }

  it("within allotment → zero overage, but the per-tier rate is still surfaced", async () => {
    const shop = await makeShop(prisma, { planTier: "STARTER" });
    await seedPeriod(shop.id, "STARTER", 300, new Date("2026-06-01T00:00:00Z"));

    const panel = await computeOveragePanel({
      shopId: shop.id,
      tier: "STARTER",
      ledger,
    });

    expect(panel.overagePhotos).toBe(0);
    expect(panel.overageCostCents).toBe(0);
    expect(panel.overageRateCents).toBe(getPlan("STARTER").overageRateCents);
  });

  it("beyond allotment → counted and priced at the tier rate", async () => {
    const shop = await makeShop(prisma, { planTier: "STARTER" });
    const allotment = getPlan("STARTER").monthlyCreditAllotment; // 500
    const overage = 37;
    await seedPeriod(
      shop.id,
      "STARTER",
      allotment + overage,
      new Date("2026-06-01T00:00:00Z"),
    );

    const panel = await computeOveragePanel({
      shopId: shop.id,
      tier: "STARTER",
      ledger,
    });

    expect(panel.overagePhotos).toBe(overage);
    expect(panel.overageCostCents).toBe(
      overage * getPlan("STARTER").overageRateCents,
    );
  });

  it("per-tier rate correct: Starter 15¢, Growth 9¢, Scale 7¢ — from getPlan", async () => {
    const cases: ReadonlyArray<["STARTER" | "GROWTH" | "SCALE", number]> = [
      ["STARTER", 15],
      ["GROWTH", 9],
      ["SCALE", 7],
    ];
    for (const [tier, rate] of cases) {
      const shop = await makeShop(prisma, { planTier: tier });
      await seedPeriod(shop.id, tier, 1, new Date("2026-06-01T00:00:00Z"));
      const panel = await computeOveragePanel({ shopId: shop.id, tier, ledger });
      expect(panel.overageRateCents).toBe(rate);
      expect(panel.overageRateCents).toBe(getPlan(tier).overageRateCents);
    }
  });

  it("period boundary: debits from a PRIOR period (before the latest PLAN_GRANT) are NOT counted", async () => {
    const shop = await makeShop(prisma, { planTier: "STARTER" });
    const allotment = getPlan("STARTER").monthlyCreditAllotment;

    // Prior period: 600 debits (100 over) — must be excluded.
    await seedPeriod(
      shop.id,
      "STARTER",
      allotment + 100,
      new Date("2026-05-01T00:00:00Z"),
    );
    // Current period: a fresh PLAN_GRANT then only 10 debits — well within.
    await seedPeriod(shop.id, "STARTER", 10, new Date("2026-06-01T00:00:00Z"));

    const panel = await computeOveragePanel({
      shopId: shop.id,
      tier: "STARTER",
      ledger,
    });

    // Only the current period counts → 10 debits < 500 allotment → 0 overage.
    expect(panel.overagePhotos).toBe(0);
    expect(panel.overageCostCents).toBe(0);
  });

  it("no PLAN_GRANT yet (no period established) → zero overage, rate surfaced", async () => {
    const shop = await makeShop(prisma, { planTier: "GROWTH" });
    // Some debits but no PLAN_GRANT — no period window to count against.
    await prisma.creditTransaction.create({
      data: { shopId: shop.id, delta: -1, reason: "BG_REMOVAL_DEBIT" },
    });

    const panel = await computeOveragePanel({
      shopId: shop.id,
      tier: "GROWTH",
      ledger,
    });

    expect(panel.overagePhotos).toBe(0);
    expect(panel.overageCostCents).toBe(0);
    expect(panel.overageRateCents).toBe(getPlan("GROWTH").overageRateCents);
  });
});
