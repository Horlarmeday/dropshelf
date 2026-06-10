// Integration tests for handleSubscriptionWebhook — the ADR 0007 idempotency
// surface. The PLAN_GRANT MUST fire exactly once per billing period, regardless
// of how many times Shopify replays the payload.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { handleSubscriptionWebhook } from "../handleSubscriptionWebhook";
import { PrismaCreditTransactionRepository } from "../../credit-ledger/repository";
import { getPlan } from "../../pricing/plans";
import { makeShop } from "../../test/factories";
import type { SubscriptionWebhookPayload } from "../types";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("handleSubscriptionWebhook (integration)", () => {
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

  function payload(
    overrides: Partial<SubscriptionWebhookPayload> & {
      shopifySubscriptionId: string;
    },
  ): SubscriptionWebhookPayload {
    return {
      status: "ACTIVE",
      currentPeriodEnd: new Date("2026-06-22T00:00:00Z"),
      ...overrides,
    };
  }

  it("first paid activation (trial elapsed): writes PLAN_GRANT for tier allotment, flips status ACTIVE, sets currentPeriodEnd, writes audit row", async () => {
    const subId = "gid://shopify/AppSubscription/first";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
      // Trial already elapsed → this ACTIVE is a real charge, not a trial
      // approval, so the plan allotment unlocks.
      trialEndsAt: new Date("2026-05-22T00:00:00Z"),
    });

    const now = new Date("2026-05-23T00:00:00Z");
    await handleSubscriptionWebhook({
      payload: payload({ shopifySubscriptionId: subId }),
      db: prisma,
      ledger,
      now,
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("ACTIVE");
    expect(reloaded.currentPeriodEnd?.toISOString()).toBe(
      "2026-06-22T00:00:00.000Z",
    );

    const txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    const planGrants = txs.filter((t) => t.reason === "PLAN_GRANT");
    expect(planGrants).toHaveLength(1);
    expect(planGrants[0]!.delta).toBe(getPlan("STARTER").monthlyCreditAllotment);

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.activated" },
    });
    expect(audits).toHaveLength(1);
    // #50 enrichment: the activated row carries the subscribed tier so
    // first-subscription tier is queryable without a synthetic change event.
    expect(audits[0]!.metadata).toEqual({
      source: "app/app_subscriptions/update",
      tier: "STARTER",
    });
  });

  it("trial approval (trialEndsAt in future): grants WELCOME only, status TRIAL, NO PLAN_GRANT, audit row written", async () => {
    const subId = "gid://shopify/AppSubscription/trial-approve";
    const shop = await makeShop(prisma, {
      // createSubscription left the shop at NONE; the merchant just approved
      // the trial on Shopify, which delivers an ACTIVE webhook.
      subscriptionStatus: "NONE",
      planTier: "GROWTH",
      shopifySubscriptionId: subId,
      trialEndsAt: new Date("2026-05-30T00:00:00Z"),
    });

    const now = new Date("2026-05-23T00:00:00Z");
    await handleSubscriptionWebhook({
      payload: payload({ shopifySubscriptionId: subId }),
      db: prisma,
      ledger,
      now,
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    // ADR 0007 §2: a trialing subscription is TRIAL in our model, not ACTIVE.
    expect(reloaded.subscriptionStatus).toBe("TRIAL");

    const txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    // WELCOME only — the plan allotment stays locked until the first charge.
    expect(txs.filter((t) => t.reason === "PLAN_GRANT")).toHaveLength(0);
    const welcome = txs.filter((t) => t.reason === "WELCOME_GRANT");
    expect(welcome).toHaveLength(1);

    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.activated" },
    });
    expect(audits).toHaveLength(1);
    // #50 enrichment: the trial-approval activated row also carries the tier.
    expect(audits[0]!.metadata).toEqual({
      source: "app/app_subscriptions/update",
      tier: "GROWTH",
    });
  });

  it("trial approval then natural conversion to paid: WELCOME at approval, PLAN_GRANT only after trial elapses", async () => {
    const subId = "gid://shopify/AppSubscription/trial-then-charge";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "NONE",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
      trialEndsAt: new Date("2026-05-30T00:00:00Z"),
    });

    // 1. Trial approval (Shopify ACTIVE during the trial window).
    await handleSubscriptionWebhook({
      payload: payload({ shopifySubscriptionId: subId }),
      db: prisma,
      ledger,
      now: new Date("2026-05-23T00:00:00Z"),
    });

    let txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    expect(txs.filter((t) => t.reason === "WELCOME_GRANT")).toHaveLength(1);
    expect(txs.filter((t) => t.reason === "PLAN_GRANT")).toHaveLength(0);

    // 2. Replay during the trial window: still WELCOME-only, idempotent.
    await handleSubscriptionWebhook({
      payload: payload({ shopifySubscriptionId: subId }),
      db: prisma,
      ledger,
      now: new Date("2026-05-25T00:00:00Z"),
    });
    txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    expect(txs.filter((t) => t.reason === "WELCOME_GRANT")).toHaveLength(1);
    expect(txs.filter((t) => t.reason === "PLAN_GRANT")).toHaveLength(0);

    // 3. Trial elapses, Shopify charges and delivers ACTIVE → plan unlocks.
    await handleSubscriptionWebhook({
      payload: payload({ shopifySubscriptionId: subId }),
      db: prisma,
      ledger,
      now: new Date("2026-05-31T00:00:00Z"),
    });

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("ACTIVE");
    txs = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    const planGrants = txs.filter((t) => t.reason === "PLAN_GRANT");
    expect(planGrants).toHaveLength(1);
    expect(planGrants[0]!.delta).toBe(getPlan("STARTER").monthlyCreditAllotment);
    // WELCOME never double-grants across the whole lifecycle.
    expect(txs.filter((t) => t.reason === "WELCOME_GRANT")).toHaveLength(1);
  });

  it("replay of the same ACTIVE payload: writes no new PLAN_GRANT, no new audit row", async () => {
    const subId = "gid://shopify/AppSubscription/replay";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
    });
    const p = payload({ shopifySubscriptionId: subId });
    const now = new Date("2026-05-23T00:00:00Z");
    await handleSubscriptionWebhook({ payload: p, db: prisma, ledger, now });
    await handleSubscriptionWebhook({ payload: p, db: prisma, ledger, now });
    await handleSubscriptionWebhook({ payload: p, db: prisma, ledger, now });

    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(1);
    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.activated" },
    });
    expect(audits).toHaveLength(1);
  });

  it("PAST_DUE delivery: updates status, no PLAN_GRANT issued", async () => {
    const subId = "gid://shopify/AppSubscription/pastdue";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
      currentPeriodEnd: new Date("2026-05-22T00:00:00Z"),
    });
    await handleSubscriptionWebhook({
      payload: payload({
        shopifySubscriptionId: subId,
        status: "PAST_DUE",
      }),
      db: prisma,
      ledger,
      now: new Date("2026-05-23T00:00:00Z"),
    });
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("PAST_DUE");
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);
  });

  it("CANCELLED delivery: status flips to CANCELLED, no PLAN_GRANT, audit row written", async () => {
    const subId = "gid://shopify/AppSubscription/cxl";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
    });
    await handleSubscriptionWebhook({
      payload: payload({
        shopifySubscriptionId: subId,
        status: "CANCELLED",
      }),
      db: prisma,
      ledger,
      now: new Date("2026-05-23T00:00:00Z"),
    });
    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("CANCELLED");
    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);
    const audits = await prisma.auditLog.findMany({
      where: { shopId: shop.id, action: "subscription.cancelled" },
    });
    expect(audits).toHaveLength(1);
  });

  it("next billing period: PLAN_GRANT for new period + EXPIRATION for prior leftover (delegated to monthlyReset)", async () => {
    const subId = "gid://shopify/AppSubscription/renew";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      shopifySubscriptionId: subId,
      currentPeriodEnd: new Date("2026-06-22T00:00:00Z"),
    });

    // Seed prior period: PLAN_GRANT + some debit so leftover > 0.
    await prisma.creditTransaction.create({
      data: { shopId: shop.id, delta: 500, reason: "PLAN_GRANT" },
    });
    await prisma.creditTransaction.create({
      data: { shopId: shop.id, delta: -200, reason: "BG_REMOVAL_DEBIT" },
    });
    await prisma.shop.update({
      where: { id: shop.id },
      data: { creditBalanceCache: 300 },
    });

    await handleSubscriptionWebhook({
      payload: payload({
        shopifySubscriptionId: subId,
        status: "ACTIVE",
        currentPeriodEnd: new Date("2026-07-22T00:00:00Z"),
      }),
      db: prisma,
      ledger,
      now: new Date("2026-06-22T00:00:00Z"),
    });

    const rows = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id },
      orderBy: { createdAt: "asc" },
    });
    const expirations = rows.filter((r) => r.reason === "EXPIRATION");
    expect(expirations).toHaveLength(1);
    expect(expirations[0]!.delta).toBe(-300);
    const planGrants = rows.filter((r) => r.reason === "PLAN_GRANT");
    expect(planGrants).toHaveLength(2);
    expect(planGrants[1]!.delta).toBe(500);

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.creditBalanceCache).toBe(500);
    expect(reloaded.currentPeriodEnd?.toISOString()).toBe(
      "2026-07-22T00:00:00.000Z",
    );
  });

  it("no-op when the payload's subscription id does not match any shop", async () => {
    await handleSubscriptionWebhook({
      payload: payload({ shopifySubscriptionId: "gid://nothing" }),
      db: prisma,
      ledger,
      now: new Date(),
    });
    const txs = await prisma.creditTransaction.count();
    expect(txs).toBe(0);
  });

  // The headline ADR 0007 assertion: trial cancellation before charge MUST NOT
  // produce any PLAN_GRANT row, no matter what happened during the trial.
  it("ADR 0007 abuse cap: trial cancel before charge → zero PLAN_GRANT rows ever", async () => {
    const subId = "gid://shopify/AppSubscription/trial-cancel";
    const shop = await makeShop(prisma, {
      subscriptionStatus: "TRIAL",
      planTier: "GROWTH",
      shopifySubscriptionId: subId,
      trialEndsAt: new Date("2026-05-29T00:00:00Z"),
    });
    await prisma.creditTransaction.create({
      data: { shopId: shop.id, delta: 10, reason: "WELCOME_GRANT" },
    });

    // Uninstall fires before any ACTIVE webhook.
    await handleSubscriptionWebhook({
      payload: payload({
        shopifySubscriptionId: subId,
        status: "CANCELLED",
      }),
      db: prisma,
      ledger,
      now: new Date("2026-05-25T00:00:00Z"),
    });

    const planGrants = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "PLAN_GRANT" },
    });
    expect(planGrants).toHaveLength(0);

    const all = await prisma.creditTransaction.findMany({ where: { shopId: shop.id } });
    expect(all).toHaveLength(1);
    expect(all[0]!.reason).toBe("WELCOME_GRANT");
    expect(all[0]!.delta).toBe(10);

    const reloaded = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(reloaded.subscriptionStatus).toBe("CANCELLED");
  });
});
