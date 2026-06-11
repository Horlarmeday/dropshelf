// Integration tests for recordPlanChange — the single writer of the
// `subscription.plan_changed` AuditLog row (issue #50).
//
// Real Postgres. The funnel writes EXACTLY ONE AuditLog row from its inputs and
// does nothing else: no Shop mutation, no ledger write, no Shopify call. These
// tests assert the row lands with the exact metadata shape (including a literal
// JSON null for the first-subscription path), the load-bearing `trigger` union
// round-trips, and the seeded Shop is left untouched.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { recordPlanChange } from "../recordPlanChange";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("recordPlanChange (integration)", () => {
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

  it('trigger "upgrade": writes one subscription.plan_changed row with the new subscription id and full metadata', async () => {
    const shop = await makeShop(prisma, {
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });

    await recordPlanChange({
      db: prisma,
      shopId: shop.id,
      fromTier: "STARTER",
      toTier: "GROWTH",
      fromSubscriptionId: "gid://shopify/AppSubscription/old",
      toSubscriptionId: "gid://shopify/AppSubscription/new",
      trigger: "upgrade",
    });

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(audits).toHaveLength(1);
    const row = audits[0]!;
    expect(row.targetType).toBe("AppSubscription");
    // targetId is the subscription AFTER the change.
    expect(row.targetId).toBe("gid://shopify/AppSubscription/new");
    expect(row.metadata).toEqual({
      fromTier: "STARTER",
      toTier: "GROWTH",
      fromSubscriptionId: "gid://shopify/AppSubscription/old",
      toSubscriptionId: "gid://shopify/AppSubscription/new",
      trigger: "upgrade",
    });
  });

  it('trigger "downgrade_effected": round-trips so the row is distinguishable from an upgrade', async () => {
    const shop = await makeShop(prisma, {
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/new",
    });

    await recordPlanChange({
      db: prisma,
      shopId: shop.id,
      fromTier: "GROWTH",
      toTier: "STARTER",
      fromSubscriptionId: "gid://shopify/AppSubscription/old",
      toSubscriptionId: "gid://shopify/AppSubscription/new",
      trigger: "downgrade_effected",
    });

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toEqual({
      fromTier: "GROWTH",
      toTier: "STARTER",
      fromSubscriptionId: "gid://shopify/AppSubscription/old",
      toSubscriptionId: "gid://shopify/AppSubscription/new",
      trigger: "downgrade_effected",
    });
  });

  it('trigger "trial_activated": the literal persists', async () => {
    const shop = await makeShop(prisma, {
      planTier: "GROWTH",
      shopifySubscriptionId: "gid://shopify/AppSubscription/paid",
    });

    await recordPlanChange({
      db: prisma,
      shopId: shop.id,
      fromTier: "STARTER",
      toTier: "GROWTH",
      fromSubscriptionId: "gid://shopify/AppSubscription/trial",
      toSubscriptionId: "gid://shopify/AppSubscription/paid",
      trigger: "trial_activated",
    });

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(audits).toHaveLength(1);
    expect((audits[0]!.metadata as { trigger: string }).trigger).toBe(
      "trial_activated",
    );
  });

  it("fromSubscriptionId: null is accepted and persisted as a literal JSON null", async () => {
    const shop = await makeShop(prisma, {
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/first",
    });

    await recordPlanChange({
      db: prisma,
      shopId: shop.id,
      fromTier: "STARTER",
      toTier: "GROWTH",
      fromSubscriptionId: null,
      toSubscriptionId: "gid://shopify/AppSubscription/first",
      trigger: "upgrade",
    });

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.plan_changed" },
    });
    expect(audits).toHaveLength(1);
    const metadata = audits[0]!.metadata as Record<string, unknown>;
    // Literally null — not absent, not the string "null".
    expect(metadata).toHaveProperty("fromSubscriptionId");
    expect(metadata.fromSubscriptionId).toBeNull();
  });

  it("writes exactly one row per call (no accidental double-write)", async () => {
    const shop = await makeShop(prisma, {
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/new",
    });

    await recordPlanChange({
      db: prisma,
      shopId: shop.id,
      fromTier: "STARTER",
      toTier: "GROWTH",
      fromSubscriptionId: "gid://shopify/AppSubscription/old",
      toSubscriptionId: "gid://shopify/AppSubscription/new",
      trigger: "upgrade",
    });

    const count = await prisma.auditLog.count({ where: { shopId: shop.id } });
    expect(count).toBe(1);
  });

  it("does not read or mutate the Shop (planTier and shopifySubscriptionId unchanged)", async () => {
    const shop = await makeShop(prisma, {
      planTier: "STARTER",
      shopifySubscriptionId: "gid://shopify/AppSubscription/old",
    });

    await recordPlanChange({
      db: prisma,
      shopId: shop.id,
      fromTier: "STARTER",
      toTier: "GROWTH",
      fromSubscriptionId: "gid://shopify/AppSubscription/old",
      toSubscriptionId: "gid://shopify/AppSubscription/new",
      trigger: "upgrade",
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({
      where: { id: shop.id },
    });
    expect(reloaded.planTier).toBe("STARTER");
    expect(reloaded.shopifySubscriptionId).toBe(
      "gid://shopify/AppSubscription/old",
    );
    expect(reloaded.updatedAt.getTime()).toBe(shop.updatedAt.getTime());
  });
});
