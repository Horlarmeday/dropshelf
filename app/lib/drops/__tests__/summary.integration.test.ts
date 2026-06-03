// Integration tests for the Post-Drop Summary aggregation (issue #20).
//
// Real Postgres. Seeds a Drop with a deterministic mix of assets, bindings,
// and BG_REMOVAL_DEBIT ledger rows, then asserts every summary field against
// the underlying counts. The aggregation reads from the Credit Ledger for
// "credits used" (CONTEXT.md §Post-Drop Summary + ADR 0001), NOT Asset.costCents
// — one case seeds a divergent costCents to prove it.
//
// computeDropSummary itself is pure; aggregateDropSummary runs the queries and
// feeds it. Both are covered here end-to-end.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import {
  makeAsset,
  makeBinding,
  makeCreditTransaction,
  makeDrop,
  makeShop,
} from "../../test/factories";
import { aggregateDropSummary } from "../repository";
import {
  MINUTES_SAVED_PER_PHOTO,
  computeDropSummary,
  formatHoursSaved,
} from "../summary";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

const HERO = "HERO" as const;
const GALLERY = "GALLERY" as const;

describe("Post-Drop Summary aggregation (issue #20)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "AuditLog", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
  });

  it("full mix: every field matches the underlying counts", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, {
      state: "COMPLETED",
      name: "Spring '26 Tee Restock",
    });

    // 10 assets: 8 BOUND, 1 REJECTED, 1 FAILED. photosProcessed = BOUND +
    // REJECTED = 9 (FAILED excluded, per the AC's "BOUND + REJECTED" wording).
    const bound: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const a = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
      bound.push(a.id);
    }
    const rejectedAsset = await makeAsset(prisma, drop.id, {
      pipelineStatus: "REJECTED",
    });
    await makeAsset(prisma, drop.id, { pipelineStatus: "FAILED" });

    // 8 bindings:
    //   5 HERO across 4 distinct variants (V1,V1,V2,V3,V4) → variantsBound = 4
    //   3 GALLERY
    //   2 CORRECTED, 1 REJECTED, rest ACCEPTED/AUTO_BOUND
    //   7 with altText
    //   productsUpdated = distinct finalProductShopifyId across NON-rejected
    //     bindings (P1, P2) → 2
    const P1 = "gid://shopify/Product/P1";
    const P2 = "gid://shopify/Product/P2";
    const heroVariants = ["V1", "V1", "V2", "V3", "V4"];
    for (let i = 0; i < heroVariants.length; i += 1) {
      await makeBinding(prisma, bound[i], {
        finalRole: HERO,
        finalVariantShopifyId: `gid://shopify/ProductVariant/${heroVariants[i]}`,
        finalProductShopifyId: i % 2 === 0 ? P1 : P2,
        reviewState: i < 2 ? "CORRECTED" : "ACCEPTED",
        altText: `alt ${i}`,
      });
    }
    // 3 GALLERY bindings (assets bound[5..7]); 2 with altText, 1 without.
    await makeBinding(prisma, bound[5], {
      finalRole: GALLERY,
      finalVariantShopifyId: "gid://shopify/ProductVariant/V5",
      finalProductShopifyId: P1,
      reviewState: "ACCEPTED",
      altText: "alt g0",
    });
    await makeBinding(prisma, bound[6], {
      finalRole: GALLERY,
      finalVariantShopifyId: "gid://shopify/ProductVariant/V6",
      finalProductShopifyId: P2,
      reviewState: "ACCEPTED",
      altText: "alt g1",
    });
    await makeBinding(prisma, bound[7], {
      finalRole: GALLERY,
      finalVariantShopifyId: "gid://shopify/ProductVariant/V7",
      finalProductShopifyId: P1,
      reviewState: "ACCEPTED",
      altText: null,
    });
    // 1 REJECTED binding on the rejected asset — its product must NOT count
    // toward productsUpdated.
    await makeBinding(prisma, rejectedAsset.id, {
      finalRole: HERO,
      finalVariantShopifyId: "gid://shopify/ProductVariant/V99",
      finalProductShopifyId: "gid://shopify/Product/P_REJECTED",
      reviewState: "REJECTED",
      altText: null,
    });

    // BG_REMOVAL_DEBIT ledger rows totaling −9 for the drop. Debits are
    // negative deltas; creditsUsed is their absolute sum.
    for (let i = 0; i < 9; i += 1) {
      await makeCreditTransaction(prisma, shop.id, {
        delta: -1,
        reason: "BG_REMOVAL_DEBIT",
        dropId: drop.id,
      });
    }
    // A non-debit grant for the same drop and a debit for ANOTHER drop — both
    // must be excluded.
    await makeCreditTransaction(prisma, shop.id, {
      delta: 100,
      reason: "PLAN_GRANT",
      dropId: drop.id,
    });
    const otherDrop = await makeDrop(prisma, shop.id, { state: "COMPLETED" });
    await makeCreditTransaction(prisma, shop.id, {
      delta: -50,
      reason: "BG_REMOVAL_DEBIT",
      dropId: otherDrop.id,
    });

    const agg = await aggregateDropSummary(prisma, drop.id);
    const summary = computeDropSummary(agg);

    expect(summary.dropName).toBe("Spring '26 Tee Restock");
    expect(summary.photosProcessed).toBe(9);
    expect(summary.variantsBound).toBe(4);
    expect(summary.productsUpdated).toBe(2);
    expect(summary.creditsUsed).toBe(9);
    expect(summary.altTextsGenerated).toBe(7);
    expect(summary.corrections).toBe(2);
    expect(summary.timeSavedMinutes).toBe(9 * MINUTES_SAVED_PER_PHOTO);
  });

  it("empty drop: every number is 0 and time saved is 0.0 hrs", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, {
      state: "COMPLETED",
      name: "Empty",
    });

    const summary = computeDropSummary(await aggregateDropSummary(prisma, drop.id));

    expect(summary.photosProcessed).toBe(0);
    expect(summary.variantsBound).toBe(0);
    expect(summary.productsUpdated).toBe(0);
    expect(summary.creditsUsed).toBe(0);
    expect(summary.altTextsGenerated).toBe(0);
    expect(summary.corrections).toBe(0);
    expect(summary.timeSavedMinutes).toBe(0);
    expect(formatHoursSaved(summary.timeSavedMinutes)).toBe("0.0 hrs");
  });

  it("all-rejected drop: variantsBound and productsUpdated are 0, corrections counted", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "COMPLETED" });
    const a1 = await makeAsset(prisma, drop.id, { pipelineStatus: "REJECTED" });
    const a2 = await makeAsset(prisma, drop.id, { pipelineStatus: "REJECTED" });
    await makeBinding(prisma, a1.id, {
      reviewState: "REJECTED",
      finalRole: HERO,
      finalVariantShopifyId: "gid://shopify/ProductVariant/VX",
      finalProductShopifyId: "gid://shopify/Product/PX",
    });
    await makeBinding(prisma, a2.id, {
      reviewState: "REJECTED",
      finalRole: HERO,
      finalVariantShopifyId: "gid://shopify/ProductVariant/VY",
      finalProductShopifyId: "gid://shopify/Product/PY",
    });

    const summary = computeDropSummary(await aggregateDropSummary(prisma, drop.id));

    expect(summary.photosProcessed).toBe(2); // both REJECTED assets count
    expect(summary.variantsBound).toBe(0);
    expect(summary.productsUpdated).toBe(0);
    expect(summary.corrections).toBe(0);
  });

  it("credits come from the ledger debits, not Asset.costCents", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "COMPLETED" });
    // Divergent costCents: if the aggregation read costCents it would report
    // 999; the ledger says 3.
    await makeAsset(prisma, drop.id, {
      pipelineStatus: "BOUND",
      costCents: 999,
    });
    for (let i = 0; i < 3; i += 1) {
      await makeCreditTransaction(prisma, shop.id, {
        delta: -1,
        reason: "BG_REMOVAL_DEBIT",
        dropId: drop.id,
      });
    }

    const summary = computeDropSummary(await aggregateDropSummary(prisma, drop.id));
    expect(summary.creditsUsed).toBe(3);
  });

  it("time-saved math reproduces the wireframe (~3.9 hrs for 187 photos)", () => {
    const summary = computeDropSummary({
      dropName: "Wireframe",
      photosProcessed: 187,
      variantsBound: 0,
      productsUpdated: 0,
      creditsUsed: 0,
      altTextsGenerated: 0,
      corrections: 0,
    });
    expect(summary.timeSavedMinutes).toBe(187 * 1.25);
    expect(formatHoursSaved(summary.timeSavedMinutes)).toBe("~3.9 hrs");
  });
});
