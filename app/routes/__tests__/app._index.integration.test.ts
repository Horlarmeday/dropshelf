// Integration tests for the Drops list home loader (issue #20).
//
// The loader backing both /app/drops and /app (app._index re-exports it).
// Splits the shop's Drops into in-progress (SCOPED/UPLOADING/PROCESSING,
// most-recent-first) and recent (COMPLETED/ARCHIVED, completedAt desc), with a
// per in-progress drop needsReview flag + progress fraction + smart-route, and
// an isEmpty flag. No N+1: needsReview and progress come from grouped queries.
//
// Real Postgres. Shopify authenticator mocked (parent app.tsx is the auth
// boundary; this test exercises the loader directly).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import {
  makeAsset,
  makeBinding,
  makeDrop,
  makeShop,
} from "../../lib/test/factories";

const authenticateAdmin = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

// The home loader signs an active-drop thumbnail per drop (issue #20 T1). Stub
// signGet so the loader never reaches real R2 (no R2_* env in test); the rest
// of the storage module is left intact. The fake URL embeds the key so tests
// can assert which asset was chosen (processed vs raw fallback).
const signGetMock = vi.hoisted(() =>
  vi.fn(async (key: string) => `https://thumb.test/${key}`),
);
vi.mock("../../lib/r2/storage", async () => {
  const actual = await vi.importActual<typeof import("../../lib/r2/storage")>(
    "../../lib/r2/storage",
  );
  return { ...actual, signGet: signGetMock };
});

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

interface InProgressDrop {
  readonly id: string;
  readonly state: string;
  readonly needsReview: boolean;
  readonly route: string;
  readonly processed: number;
  readonly total: number;
  readonly createdAtIso: string;
  readonly dominantStatus: string | null;
  readonly hasFailure: boolean;
  readonly thumbnailUrl: string | null;
}
interface RecentDrop {
  readonly id: string;
  readonly state: string;
  readonly photoCount: number;
  readonly hoursSaved: string;
}
interface HomeData {
  readonly isEmpty: boolean;
  readonly inProgress: readonly InProgressDrop[];
  readonly recent: readonly RecentDrop[];
}

async function loadHome(): Promise<HomeData> {
  const { loader } = await import("../app.drops._index");
  const result = await loader({
    request: new Request("https://example.myshopify.com/app/drops"),
    params: {},
    context: {},
  } as Parameters<typeof loader>[0]);
  if (result instanceof Response) {
    // A redirect/error — surface its status for the test to assert on.
    throw new Response(result.body, { status: result.status });
  }
  return result as unknown as HomeData;
}

describe("Drops list home loader (issue #20)", () => {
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
    authenticateAdmin.mockReset();
  });

  it("empty: zero drops → isEmpty true, both lists empty", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const data = await loadHome();
    expect(data.isEmpty).toBe(true);
    expect(data.inProgress).toEqual([]);
    expect(data.recent).toEqual([]);
  });

  it("in-progress split + sort: SCOPED/UPLOADING/PROCESSING, most-recent-first", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    // Insert oldest → newest so updatedAt ordering is deterministic.
    const scoped = await makeDrop(prisma, shop.id, { state: "SCOPED" });
    await new Promise((r) => setTimeout(r, 5));
    const uploading = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await new Promise((r) => setTimeout(r, 5));
    const processing = await makeDrop(prisma, shop.id, { state: "PROCESSING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();

    expect(data.recent).toEqual([]);
    expect(data.inProgress.map((d) => d.id)).toEqual([
      processing.id,
      uploading.id,
      scoped.id,
    ]);
    expect(data.isEmpty).toBe(false);

    // Each active card carries a valid ISO createdAt that round-trips — the
    // "Started N ago" label parses it client-side (formatRelativeTime).
    for (const card of data.inProgress) {
      expect(typeof card.createdAtIso).toBe("string");
      expect(Number.isNaN(Date.parse(card.createdAtIso))).toBe(false);
    }
  });

  it("recent split: COMPLETED + ARCHIVED in recent, completedAt desc", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const older = await makeDrop(prisma, shop.id, {
      state: "COMPLETED",
      completedAt: new Date("2026-05-01T00:00:00Z"),
    });
    const newer = await makeDrop(prisma, shop.id, {
      state: "ARCHIVED",
      completedAt: new Date("2026-05-20T00:00:00Z"),
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();

    expect(data.inProgress).toEqual([]);
    expect(data.recent.map((d) => d.id)).toEqual([newer.id, older.id]);
  });

  it("needsReview: PROCESSING with a PENDING_REVIEW binding → needsReview + /review route", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const withReview = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const ra = await makeAsset(prisma, withReview.id, {
      pipelineStatus: "CLASSIFIED",
    });
    await makeBinding(prisma, ra.id, { reviewState: "PENDING_REVIEW" });

    const clean = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const ca = await makeAsset(prisma, clean.id, { pipelineStatus: "BOUND" });
    await makeBinding(prisma, ca.id, { reviewState: "ACCEPTED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();

    const withReviewCard = data.inProgress.find((d) => d.id === withReview.id);
    const cleanCard = data.inProgress.find((d) => d.id === clean.id);
    expect(withReviewCard?.needsReview).toBe(true);
    expect(withReviewCard?.route).toBe(`/app/drops/${withReview.id}/review`);
    expect(cleanCard?.needsReview).toBe(false);
    expect(cleanCard?.route).toBe(`/app/drops/${clean.id}/processing`);
  });

  it("progress fraction: terminal assets / total per in-progress drop", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" }); // terminal
    await makeAsset(prisma, drop.id, { pipelineStatus: "REJECTED" }); // terminal
    await makeAsset(prisma, drop.id, { pipelineStatus: "BG_REMOVING" }); // in-flight
    await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFYING" }); // in-flight

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();
    const card = data.inProgress.find((d) => d.id === drop.id);
    expect(card?.processed).toBe(2);
    expect(card?.total).toBe(4);
  });

  it("stage info: dominant status (earliest on count-tie) + failure flag", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    // One asset in each of four statuses → all tie at count 1, so the dominant
    // is the earliest in pipeline order (BG_REMOVING). REJECTED sets hasFailure.
    await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "REJECTED" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "BG_REMOVING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFYING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();
    const card = data.inProgress.find((d) => d.id === drop.id);
    expect(card?.dominantStatus).toBe("BG_REMOVING");
    expect(card?.hasFailure).toBe(true);
    expect(card?.total).toBe(4);
  });

  it("stage info: count majority beats earliest-stage tiebreak", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    // CLASSIFYING is the clear majority (2 vs 1) even though BG_REMOVING is
    // earlier in the pipeline — count wins over order.
    await makeAsset(prisma, drop.id, { pipelineStatus: "BG_REMOVING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFYING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFYING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();
    const card = data.inProgress.find((d) => d.id === drop.id);
    expect(card?.dominantStatus).toBe("CLASSIFYING");
    expect(card?.hasFailure).toBe(false);
  });

  it("thumbnail: processed image preferred, raw used as fallback", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });

    // Drop with a processed image → thumbnail signs the processed key.
    const withProcessed = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    await makeAsset(prisma, withProcessed.id, {
      pipelineStatus: "BG_REMOVED",
      r2KeyProcessed: "shops/test/processed/hero.png",
    });

    // Drop with only a raw upload → thumbnail falls back to the raw key.
    const rawOnly = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    const rawAsset = await makeAsset(prisma, rawOnly.id, {
      pipelineStatus: "UPLOADED",
    });

    // Drop with no assets at all → null thumbnail, no sign call.
    const empty = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();

    const processedCard = data.inProgress.find((d) => d.id === withProcessed.id);
    const rawCard = data.inProgress.find((d) => d.id === rawOnly.id);
    const emptyCard = data.inProgress.find((d) => d.id === empty.id);

    expect(processedCard?.thumbnailUrl).toBe(
      "https://thumb.test/shops/test/processed/hero.png",
    );
    expect(rawCard?.thumbnailUrl).toBe(`https://thumb.test/${rawAsset.r2KeyRaw}`);
    expect(emptyCard?.thumbnailUrl).toBeNull();
  });

  it("recent drop carries photoCount and a time-saved label", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, {
      state: "COMPLETED",
      completedAt: new Date("2026-05-12T00:00:00Z"),
    });
    // 187 photos processed → "~3.9 hrs".
    for (let i = 0; i < 187; i += 1) {
      await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    }

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });
    const data = await loadHome();
    const row = data.recent.find((d) => d.id === drop.id);
    expect(row?.photoCount).toBe(187);
    expect(row?.hoursSaved).toBe("~3.9 hrs");
  });

  it("wrong-shop isolation: shop B's drops never appear for shop A", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    await makeDrop(prisma, shopB.id, { state: "PROCESSING" });
    await makeDrop(prisma, shopB.id, { state: "COMPLETED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });
    const data = await loadHome();
    expect(data.isEmpty).toBe(true);
    expect(data.inProgress).toEqual([]);
    expect(data.recent).toEqual([]);
  });

  it("auth-gate: no session → loader throws (parent boundary convention)", async () => {
    authenticateAdmin.mockRejectedValueOnce(
      new Response(null, { status: 401 }),
    );
    await expect(loadHome()).rejects.toBeDefined();
  });
});
