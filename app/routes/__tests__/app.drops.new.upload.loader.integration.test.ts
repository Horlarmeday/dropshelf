// Integration tests for the upload page loader at /app/drops/new/upload (issue #12).
//
// Covers state-based redirects, balance return, asset listing, and foreign-shop rejection.
//
// Real Postgres. Shopify authenticator is mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeAsset, makeColorReference, makeDrop, makeShop } from "../../lib/test/factories";

const authenticateAdmin = vi.hoisted(() => vi.fn());

vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

async function loadPage(dropId: string): Promise<Response> {
  // Re-import each time so the module picks up mock state.
  const { loader } = await import("../app.drops.new.upload");
  const result = await loader({
    request: new Request(
      `https://example.myshopify.com/app/drops/new/upload?dropId=${dropId}`,
    ),
    params: {},
    context: {},
  } as Parameters<typeof loader>[0]);
  // The loader either returns a Response (redirect/error) or a plain object.
  if (result instanceof Response) return result;
  // Wrap plain data in a 200 Response-like contract for uniform assertions.
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("upload page loader /app/drops/new/upload (issue #12)", () => {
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

  it("SCOPED with no assets: returns { drop, assets: [], currentBalance }", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.drop).toBeDefined();
    expect(data.drop).toMatchObject({ id: drop.id, state: "SCOPED" });
    expect(data.assets).toEqual([]);
    expect(data.currentBalance).toBe(0);
  });

  it("UPLOADING with 3 assets: returns the 3 assets", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "PENDING_UPLOAD" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    const assets = data.assets as Array<Record<string, unknown>>;
    expect(assets).toHaveLength(3);

    // UPLOADED assets get a presigned GET preview URL; others get null.
    const uploaded = assets.filter((a) => a.pipelineStatus === "UPLOADED");
    const pending = assets.filter((a) => a.pipelineStatus === "PENDING_UPLOAD");
    expect(uploaded).toHaveLength(2);
    for (const a of uploaded) {
      expect(typeof a.previewUrl).toBe("string");
      expect(a.previewUrl as string).toContain("X-Amz-Signature");
    }
    for (const a of pending) {
      expect(a.previewUrl).toBeNull();
    }
  });

  it("REJECTED asset surfaces a human-readable reason via failureMessage (#54 AC #5)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await makeAsset(prisma, drop.id, {
      pipelineStatus: "REJECTED",
      failureReason: "not_apparel",
    });
    await makeAsset(prisma, drop.id, {
      pipelineStatus: "REJECTED",
      failureReason: "unsafe_content",
    });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    const assets = data.assets as Array<Record<string, unknown>>;

    const notApparel = assets.find((a) => a.pipelineStatus === "REJECTED" && /apparel photo/i.test(String(a.failureMessage)));
    expect(notApparel).toBeDefined();
    // The raw enum must NOT leak — the merchant sees microcopy, not "not_apparel".
    for (const a of assets) {
      expect(a.failureMessage).not.toBe("not_apparel");
      expect(a.failureMessage).not.toBe("unsafe_content");
    }
    // Non-rejected assets carry no failureMessage.
    const uploaded = assets.find((a) => a.pipelineStatus === "UPLOADED");
    expect(uploaded?.failureMessage).toBeNull();
  });

  it("DRAFT redirects to /app/drops/new/scope?dropId=<id>", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "DRAFT" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    expect(res.status).toBe(302);
    const location = res.headers.get("Location");
    expect(location).toBe(`/app/drops/new/scope?dropId=${drop.id}`);
  });

  it("PROCESSING redirects to /app/drops/:dropId/processing", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    expect(res.status).toBe(302);
    const location = res.headers.get("Location");
    expect(location).toBe(`/app/drops/${drop.id}/processing`);
  });

  it("foreign shop drop returns 404", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const res = await loadPage(otherDrop.id);
    expect(res.status).toBe(404);
  });

  // ── JIT color-reference capture loader fields (issue #19) ──────────────────

  it("computes missingColorRefs as snapshot colors minus existing references", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const P1 = "gid://shopify/Product/P1";
    const drop = await makeDrop(prisma, shop.id, {
      state: "SCOPED",
      scopedProductIds: [P1],
      variantSnapshot: [
        { productId: P1, variantId: "v1", productTitle: "Tee", color: "Sage", size: "M", position: 1 },
        { productId: P1, variantId: "v2", productTitle: "Tee", color: "Cream", size: "M", position: 2 },
      ],
    });
    // Sage already has a reference; Cream does not.
    await makeColorReference(prisma, shop.id, P1, "Sage", {
      source: "MERCHANT_HEX",
      hex: "#9caf88",
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    const { missingColorRefs } = (await res.json()) as {
      missingColorRefs: Array<{ productShopifyId: string; productTitle: string; colorLabel: string }>;
    };
    expect(missingColorRefs).toEqual([
      { productShopifyId: P1, productTitle: "Tee", colorLabel: "Cream" },
    ]);
  });

  it("returns no missing refs (and no past photos) when every in-scope color is referenced", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const P1 = "gid://shopify/Product/P1";
    const drop = await makeDrop(prisma, shop.id, {
      state: "SCOPED",
      scopedProductIds: [P1],
      variantSnapshot: [
        { productId: P1, variantId: "v1", productTitle: "Tee", color: "Sage", size: "M", position: 1 },
      ],
    });
    await makeColorReference(prisma, shop.id, P1, "Sage", { source: "MERCHANT_HEX", hex: "#9caf88" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    const { missingColorRefs, pastPhotos } = (await res.json()) as {
      missingColorRefs: unknown[];
      pastPhotos: unknown[];
    };
    expect(missingColorRefs).toEqual([]);
    // pastPhotos is only computed when there ARE missing refs (avoids needless
    // signing work) — so it's empty here.
    expect(pastPhotos).toEqual([]);
  });

  it("eyedropper pastPhotos: signs BOUND processed cutouts when colors are missing", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const P1 = "gid://shopify/Product/P1";
    const drop = await makeDrop(prisma, shop.id, {
      state: "SCOPED",
      scopedProductIds: [P1],
      variantSnapshot: [
        { productId: P1, variantId: "v1", productTitle: "Tee", color: "Cream", size: "M", position: 1 },
      ],
    });
    // A previously bound asset (any drop in the shop) the eyedropper can sample.
    const boundDrop = await makeDrop(prisma, shop.id, { state: "COMPLETED" });
    await makeAsset(prisma, boundDrop.id, {
      pipelineStatus: "BOUND",
      r2KeyProcessed: `shops/${shop.id}/drops/${boundDrop.id}/processed/bound.png`,
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const res = await loadPage(drop.id);
    const { pastPhotos } = (await res.json()) as {
      pastPhotos: Array<{ assetId: string; url: string }>;
    };
    expect(pastPhotos).toHaveLength(1);
    expect(pastPhotos[0].url).toContain("X-Amz-Signature");
  });
});
