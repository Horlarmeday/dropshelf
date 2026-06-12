// Integration tests for the UPGRADE flow (issue #22).
//
// Real Postgres + fake billing client + real Credit Ledger. Two halves:
//   - upgradeSubscription (initiation): sends `replacementBehavior: STANDARD`,
//     returns a confirmationUrl, grants NOTHING (Decision 5 — log/grant on the
//     confirmed transition, not on intent).
//   - finalizeUpgrade (return handler, the #50 call site): reads `fromTier`
//     BEFORE the overwrite, calls `upgradeGrant` (the +difference), overwrites
//     `Shop.planTier`, then calls `recordPlanChange(trigger: "upgrade")`.
//     Idempotent — Shopify can hit the return twice; the replay writes no second
//     grant and no second audit row.
//
// The headline ADR-anchored assertion: Starter (500) → Growth (2000) grants
// exactly +1500 (the DIFFERENCE), NOT the full 2000.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { upgradeSubscription } from "../upgradeSubscription";
import { finalizeUpgrade } from "../finalizeUpgrade";
import { PrismaCreditTransactionRepository } from "../../credit-ledger/repository";
import { computeBalance } from "../../credit-ledger/computeBalance";
import { getPlan } from "../../pricing/plans";
import type { FakeBillingClient } from "../testFakes";
import { makeFakeBillingClient } from "../testFakes";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("upgrade flow (#22)", () => {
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

  // ── Initiation ────────────────────────────────────────────────────────────

  it("initiation sends replacementBehavior: STANDARD and returns a confirmationUrl, grants nothing", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });

    const res = await upgradeSubscription({
      shopId: shop.id,
      toTier: "GROWTH",
      returnUrl: "https://admin.shopify.com/store/x/apps/dropshelf/app/settings",
      billingClient,
      db: prisma,
    });

    expect(res.confirmationUrl).toMatch(/^https:\/\/shopify\.example\/confirm\//);
    expect(billingClient.calls.subscriptionCreate).toHaveLength(1);
    const create = billingClient.calls.subscriptionCreate[0]!;
    expect(create.replacementBehavior).toBe("STANDARD");
    expect(create.name).toBe("DropShelf Growth");

    // No grant at initiation.
    const grants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(grants).toHaveLength(0);
    // planTier still STARTER until the return finalizes.
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.planTier).toBe("STARTER");
  });

  // ── Finalization (return handler) ──────────────────────────────────────────

  it("Starter→Growth grants exactly +1500 (the difference, NOT 2000)", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
      creditBalanceCache: 300,
    });
    // Seed a known balance via the ledger so computeBalance agrees with cache.
    await ledger.insertTransaction({
      shopId: shop.id,
      delta: 300,
      reason: "PLAN_GRANT",
      metadata: { tier: "STARTER" },
    });
    await ledger.writeBalanceCache(shop.id, 300);
    const before = await computeBalance(ledger, shop.id);

    await finalizeUpgrade({
      shopId: shop.id,
      toTier: "GROWTH",
      newSubscriptionId: "gid://shopify/AppSubscription/new",
      db: prisma,
      ledger,
      billingClient,
    });

    const upgradeGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
      orderBy: { createdAt: "asc" },
    });
    // The seeded grant + the upgrade grant.
    const upgradeRow = upgradeGrants.find(
      (g) => g.metadata !== null && (g.metadata as Record<string, unknown>).upgradeFrom === "STARTER",
    )!;
    expect(upgradeRow).toBeDefined();
    expect(upgradeRow.delta).toBe(1500);
    expect(upgradeRow.delta).not.toBe(2000);
    const meta = upgradeRow.metadata as Record<string, unknown>;
    expect(meta.upgradeFrom).toBe("STARTER");
    expect(meta.upgradeTo).toBe("GROWTH");

    // Sanity: the difference is exactly what plans.ts says.
    expect(upgradeRow.delta).toBe(
      getPlan("GROWTH").monthlyCreditAllotment -
        getPlan("STARTER").monthlyCreditAllotment,
    );

    // Balance preserved: before + 1500.
    const after = await computeBalance(ledger, shop.id);
    expect(after).toBe(before + 1500);
  });

  it("overwrites Shop.planTier to GROWTH and keeps subscriptionStatus ACTIVE", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });

    await finalizeUpgrade({
      shopId: shop.id,
      toTier: "GROWTH",
      newSubscriptionId: "gid://shopify/AppSubscription/new",
      db: prisma,
      ledger,
      billingClient,
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.planTier).toBe("GROWTH");
    expect(reloaded.subscriptionStatus).toBe("ACTIVE");
    expect(reloaded.shopifySubscriptionId).toBe("gid://shopify/AppSubscription/new");
  });

  it("calls recordPlanChange(trigger: upgrade) — writes exactly one subscription.plan_changed row with the funnel's shape", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });

    await finalizeUpgrade({
      shopId: shop.id,
      toTier: "GROWTH",
      newSubscriptionId: "gid://shopify/AppSubscription/new",
      db: prisma,
      ledger,
      billingClient,
    });

    const planChanged = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(planChanged).toHaveLength(1);
    const row = planChanged[0]!;
    // The funnel writes targetType AppSubscription, targetId = new sub id.
    expect(row.targetType).toBe("AppSubscription");
    expect(row.targetId).toBe("gid://shopify/AppSubscription/new");
    const meta = row.metadata as Record<string, unknown>;
    expect(meta.fromTier).toBe("STARTER");
    expect(meta.toTier).toBe("GROWTH");
    expect(meta.fromSubscriptionId).toBe("gid://shopify/AppSubscription/old");
    expect(meta.toSubscriptionId).toBe("gid://shopify/AppSubscription/new");
    expect(meta.trigger).toBe("upgrade");
  });

  it("idempotent: replaying the return writes no second grant and no second audit row", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });

    const args = {
      shopId: shop.id,
      toTier: "GROWTH" as const,
      newSubscriptionId: "gid://shopify/AppSubscription/new",
      db: prisma,
      ledger,
      billingClient,
    };
    await finalizeUpgrade(args);
    await finalizeUpgrade(args); // replay

    const grants = await prisma.creditTransaction.findMany({
      where: {
        shopId: shop.id,
        reason: "PLAN_GRANT",
      },
    });
    const upgradeGrants = grants.filter(
      (g) => g.metadata !== null && (g.metadata as Record<string, unknown>).upgradeFrom === "STARTER",
    );
    expect(upgradeGrants).toHaveLength(1);

    const planChanged = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(planChanged).toHaveLength(1);
  });

  it("same-tier no-op: 'upgrading' to the current tier writes no grant and no plan_changed row", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "GROWTH",
      shopifySubscriptionId: "gid://shopify/AppSubscription/g",
    });

    await finalizeUpgrade({
      shopId: shop.id,
      toTier: "GROWTH",
      newSubscriptionId: "gid://shopify/AppSubscription/g",
      db: prisma,
      ledger,
      billingClient,
    });

    const grants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(grants).toHaveLength(0);
    const planChanged = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(planChanged).toHaveLength(0);
  });
});
