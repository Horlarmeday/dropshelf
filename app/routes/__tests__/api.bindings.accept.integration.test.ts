// Integration tests for POST /app/api/bindings/:bindingId/accept (issue #18).
//
// The Review Queue's primary mutation. Folds in "Correct" (accept-with-edits):
// the endpoint distinguishes ACCEPTED vs CORRECTED by comparing the merchant
// payload against the binding's proposed_* fields. On success it persists
// final_*, flips reviewState, and enqueues bind-shopify with an idempotent
// jobId (`${assetId}--bind-shopify`) so re-runs collapse into a single job.
//
// Substrate: real Postgres (TRUNCATE between specs), real Redis (the
// bind-shopify queue is drained between specs). Shopify auth is mocked.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";

import { makeAsset, makeBinding, makeColorReference, makeDrop, makeShop } from "../../lib/test/factories";

// Mock the Shopify authenticator BEFORE importing the route. Each test calls
// `authenticateAdmin.mockResolvedValueOnce(...)` to inject the session shape.
const authenticateAdmin = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

// Mock R2's readObject so the auto-backfill sampler (issue #19) reads a known
// fixture cutout instead of hitting a real bucket (R2 is not part of the test
// substrate). Each test sets the bytes via `setProcessedBytes`. The rest of the
// storage module (signGet etc.) is left intact via importActual.
const readObjectMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/r2/storage", async () => {
  const actual = await vi.importActual<typeof import("../../lib/r2/storage")>(
    "../../lib/r2/storage",
  );
  return { ...actual, readObject: readObjectMock };
});

// Build an opaque flat-color PNG whose dominant sampled color is `hex`.
async function flatPng(hex: string): Promise<Buffer> {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`bad hex ${hex}`);
  const r = parseInt(m[1], 16);
  const g = parseInt(m[2], 16);
  const b = parseInt(m[3], 16);
  return sharp({
    create: { width: 32, height: 32, channels: 4, background: { r, g, b, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

function setProcessedBytes(bytes: Buffer): void {
  readObjectMock.mockResolvedValue(bytes);
}

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

// Point queue helpers at the test Redis. Pinned in beforeAll because the
// queue singleton (app/lib/queues.ts) reads REDIS_URL on first getQueue().
let prevRedisUrl: string | undefined;

function postJson(bindingId: string, body: Record<string, unknown> = {}): Request {
  return new Request(`https://example.myshopify.com/app/api/bindings/${bindingId}/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /app/api/bindings/:bindingId/accept (issue #18)", () => {
  beforeAll(async () => {
    prevRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = TEST_REDIS_URL;
    await prisma.$connect();
  });

  afterAll(async () => {
    const { closeAll } = await import("../../lib/queues");
    await closeAll();
    await prisma.$disconnect();
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "AuditLog", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    authenticateAdmin.mockReset();
    readObjectMock.mockReset();

    // Drain the bind-shopify queue so a leftover job from a prior spec doesn't
    // satisfy this spec's "exactly one job" assertion.
    const { getQueue } = await import("../../lib/queues");
    await getQueue("bind-shopify").obliterate({ force: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
  });

  // Convenience: seed a Drop in PROCESSING with one Asset (BINDING_TO_SHOPIFY,
  // matching the realistic "low-confidence Binding waiting for the merchant"
  // shape) and a PENDING_REVIEW Binding with sensible proposed_* values.
  async function seedReviewableBinding(
    overrides?: {
      readonly bindingOverrides?: Parameters<typeof makeBinding>[2];
      readonly assetStatus?: "CLASSIFIED" | "BINDING_TO_SHOPIFY";
    },
  ) {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, {
      state: "PROCESSING",
      scopedProductIds: ["gid://shopify/Product/P1"],
    });
    const asset = await makeAsset(prisma, drop.id, {
      pipelineStatus: overrides?.assetStatus ?? "CLASSIFIED",
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/a.png`,
    });
    const binding = await makeBinding(prisma, asset.id, {
      reviewState: "PENDING_REVIEW",
      proposedProductShopifyId: "gid://shopify/Product/P1",
      proposedVariantShopifyId: "gid://shopify/ProductVariant/V1",
      proposedRole: "HERO",
      proposedColor: "Sage",
      confidence: 0.55,
      ...(overrides?.bindingOverrides ?? {}),
    });
    return { shop, drop, asset, binding };
  }

  async function invokeAction(req: Request, bindingId: string) {
    const { action } = await import("../app.api.bindings.$bindingId.accept");
    return action({
      request: req,
      params: { bindingId },
      context: {},
    } as unknown as Parameters<typeof action>[0]);
  }

  async function countBindShopifyJobsForAsset(assetId: string): Promise<number> {
    const { getQueue } = await import("../../lib/queues");
    const jobs = await getQueue("bind-shopify").getJobs(
      ["waiting", "delayed", "active", "completed", "failed", "paused"],
    );
    return jobs.filter((j) => (j.data as { assetId?: string }).assetId === assetId).length;
  }

  it("no edits: Binding → ACCEPTED, final_* mirrors proposed_*, one bind-shopify job", async () => {
    const { shop, asset, binding } = await seedReviewableBinding();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(200);

    const reloaded = await prisma.binding.findUniqueOrThrow({ where: { id: binding.id } });
    expect(reloaded.reviewState).toBe("ACCEPTED");
    expect(reloaded.finalProductShopifyId).toBe(binding.proposedProductShopifyId);
    expect(reloaded.finalVariantShopifyId).toBe(binding.proposedVariantShopifyId);
    expect(reloaded.finalRole).toBe(binding.proposedRole);
    expect(reloaded.reviewedAt).not.toBeNull();

    expect(await countBindShopifyJobsForAsset(asset.id)).toBe(1);
  });

  it("variant edit: Binding → CORRECTED, finalVariantShopifyId reflects edit, bind-shopify enqueued", async () => {
    const { shop, asset, binding } = await seedReviewableBinding();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(
      postJson(binding.id, { variantShopifyId: "gid://shopify/ProductVariant/V2" }),
      binding.id,
    );
    expect(res.status).toBe(200);

    const reloaded = await prisma.binding.findUniqueOrThrow({ where: { id: binding.id } });
    expect(reloaded.reviewState).toBe("CORRECTED");
    expect(reloaded.finalVariantShopifyId).toBe("gid://shopify/ProductVariant/V2");
    // Unchanged fields still mirror proposed_*.
    expect(reloaded.finalProductShopifyId).toBe(binding.proposedProductShopifyId);
    expect(reloaded.finalRole).toBe(binding.proposedRole);

    expect(await countBindShopifyJobsForAsset(asset.id)).toBe(1);
  });

  it("role edit: Binding → CORRECTED, finalRole reflects edit", async () => {
    const { shop, binding } = await seedReviewableBinding();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, { role: "GALLERY" }), binding.id);
    expect(res.status).toBe(200);

    const reloaded = await prisma.binding.findUniqueOrThrow({ where: { id: binding.id } });
    expect(reloaded.reviewState).toBe("CORRECTED");
    expect(reloaded.finalRole).toBe("GALLERY");
  });

  it("idempotency: second call returns 409, exactly one bind-shopify job", async () => {
    const { shop, asset, binding } = await seedReviewableBinding();

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    const first = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(first.status).toBe(200);

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    const second = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(second.status).toBe(409);
    const body = (await second.json()) as { code: string };
    expect(body.code).toBe("binding_not_pending_review");

    expect(await countBindShopifyJobsForAsset(asset.id)).toBe(1);
  });

  it("non-PENDING_REVIEW binding: 409 binding_not_pending_review", async () => {
    const { shop, binding } = await seedReviewableBinding({
      bindingOverrides: { reviewState: "AUTO_BOUND" },
    });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("binding_not_pending_review");
  });

  it("wrong-shop session: 404 binding_not_found", async () => {
    const { binding } = await seedReviewableBinding();
    // Session for a *different* shop.
    const otherShop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: otherShop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("binding_not_found");
  });

  it("missing bindingId param: 400 missing_binding_id", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const { action } = await import("../app.api.bindings.$bindingId.accept");
    const res = await action({
      request: postJson("ignored"),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);
    expect(res.status).toBe(400);
  });

  it("BINDING_TO_SHOPIFY asset (failure-reason path #17): accept enqueues bind-shopify; jobId idempotent", async () => {
    // Per the issue's #17 coordination: the asset can already be at
    // BINDING_TO_SHOPIFY when its Binding was routed PENDING_REVIEW by the
    // worker after a persistent bind failure. Accept must still enqueue
    // bind-shopify (the worker is idempotent on BOUND; the current state is
    // pre-bind, so it'll re-run with the merchant-confirmed final_*).
    const { shop, asset, binding } = await seedReviewableBinding({
      assetStatus: "BINDING_TO_SHOPIFY",
    });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(200);
    expect(await countBindShopifyJobsForAsset(asset.id)).toBe(1);
  });

  it("auto-backfill (#19): ACCEPTED for an unreferenced color → one AUTO_FROM_CONFIRMED_BINDING row", async () => {
    // ADR 0002: a confirmed binding auto-populates the reference if none
    // exists. The sampler reads the processed cutout (mocked here) and
    // persists its dominant color for (shop, P1, "Sage").
    const { shop, binding } = await seedReviewableBinding();
    setProcessedBytes(await flatPng("#9caf88"));
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(200);

    const refs = await prisma.colorReference.findMany({ where: { shopId: shop.id } });
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      productShopifyId: "gid://shopify/Product/P1",
      colorLabel: "Sage",
      source: "AUTO_FROM_CONFIRMED_BINDING",
    });
    expect(refs[0].hex).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("auto-backfill (#19): CORRECTED maps the corrected variant → snapshot color", async () => {
    // Color is variant-encoded (#18): a Color edit arrives as a different
    // finalVariantShopifyId. The endpoint maps V2 → "Cream" via the Drop's
    // variantSnapshot and backfills for (P1, Cream).
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, {
      state: "PROCESSING",
      scopedProductIds: ["gid://shopify/Product/P1"],
      variantSnapshot: [
        { productId: "gid://shopify/Product/P1", variantId: "gid://shopify/ProductVariant/V1", productTitle: "Tee", color: "Sage", size: "M", position: 1 },
        { productId: "gid://shopify/Product/P1", variantId: "gid://shopify/ProductVariant/V2", productTitle: "Tee", color: "Cream", size: "M", position: 2 },
      ],
    });
    const asset = await makeAsset(prisma, drop.id, {
      pipelineStatus: "CLASSIFIED",
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/a.png`,
    });
    const binding = await makeBinding(prisma, asset.id, {
      reviewState: "PENDING_REVIEW",
      proposedProductShopifyId: "gid://shopify/Product/P1",
      proposedVariantShopifyId: "gid://shopify/ProductVariant/V1",
      proposedRole: "HERO",
      proposedColor: "Sage",
      confidence: 0.55,
    });

    setProcessedBytes(await flatPng("#f5f0e1"));
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(
      postJson(binding.id, { variantShopifyId: "gid://shopify/ProductVariant/V2" }),
      binding.id,
    );
    expect(res.status).toBe(200);

    const refs = await prisma.colorReference.findMany({ where: { shopId: shop.id } });
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      colorLabel: "Cream",
      source: "AUTO_FROM_CONFIRMED_BINDING",
    });
  });

  it("auto-backfill (#19): an existing merchant reference is NOT overwritten", async () => {
    const { shop, binding } = await seedReviewableBinding();
    await makeColorReference(prisma, shop.id, "gid://shopify/Product/P1", "Sage", {
      source: "MERCHANT_HEX",
      hex: "#123456",
    });
    setProcessedBytes(await flatPng("#9caf88"));
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(200);

    const refs = await prisma.colorReference.findMany({ where: { shopId: shop.id } });
    expect(refs).toHaveLength(1);
    expect(refs[0].source).toBe("MERCHANT_HEX");
    expect(refs[0].hex).toBe("#123456");
    // The sampler must not even be read when a reference already exists.
    expect(readObjectMock).not.toHaveBeenCalled();
  });

  it("auto-backfill (#19): sampler returns null (noisy cutout) → no row, clean provenance", async () => {
    const { shop, binding } = await seedReviewableBinding();
    // Fully transparent PNG → sampleDominantColor returns null.
    const transparent = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    setProcessedBytes(transparent);
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAction(postJson(binding.id, {}), binding.id);
    expect(res.status).toBe(200);

    const refs = await prisma.colorReference.findMany({ where: { shopId: shop.id } });
    expect(refs).toEqual([]);
  });
});
