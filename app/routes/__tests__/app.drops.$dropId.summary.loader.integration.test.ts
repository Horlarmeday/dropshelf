// Integration tests for the summary route loader (issue #20).
//
// A COMPLETED drop renders the summary DTO; a still-PROCESSING drop hitting
// /summary redirects via routeForDrop; a foreign-shop dropId → 404.
//
// Real Postgres. Shopify authenticator mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import {
  makeAsset,
  makeBinding,
  makeCreditTransaction,
  makeDrop,
  makeShop,
} from "../../lib/test/factories";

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

async function loadSummary(dropId: string): Promise<Response | Record<string, unknown>> {
  const { loader } = await import("../app.drops.$dropId.summary");
  const result = await loader({
    request: new Request(
      `https://example.myshopify.com/app/drops/${dropId}/summary`,
    ),
    params: { dropId },
    context: {},
  } as unknown as Parameters<typeof loader>[0]);
  return result as Response | Record<string, unknown>;
}

describe("summary route loader (issue #20)", () => {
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

  it("COMPLETED drop: returns the summary DTO + admin link + drop name", async () => {
    const shop = await makeShop(prisma, {
      subscriptionStatus: "ACTIVE",
    });
    const drop = await makeDrop(prisma, shop.id, {
      state: "COMPLETED",
      name: "Q1 Hoodie Drop",
    });
    const a = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    await makeBinding(prisma, a.id, {
      reviewState: "ACCEPTED",
      finalRole: "HERO",
      finalVariantShopifyId: "gid://shopify/ProductVariant/V1",
      finalProductShopifyId: "gid://shopify/Product/P1",
      altText: "a tee",
    });
    await makeCreditTransaction(prisma, shop.id, {
      delta: -1,
      reason: "BG_REMOVAL_DEBIT",
      dropId: drop.id,
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const result = await loadSummary(drop.id);
    expect(result).not.toBeInstanceOf(Response);
    const data = result as {
      summary: {
        dropName: string;
        photosProcessed: number;
        variantsBound: number;
        productsUpdated: number;
        creditsUsed: number;
        altTextsGenerated: number;
        corrections: number;
        timeSavedMinutes: number;
      };
      adminProductsUrl: string;
      hoursSaved: string;
    };
    expect(data.summary.dropName).toBe("Q1 Hoodie Drop");
    expect(data.summary.photosProcessed).toBe(1);
    expect(data.summary.variantsBound).toBe(1);
    expect(data.summary.productsUpdated).toBe(1);
    expect(data.summary.creditsUsed).toBe(1);
    expect(data.summary.altTextsGenerated).toBe(1);
    expect(data.adminProductsUrl).toContain("/admin/products");
    expect(data.adminProductsUrl).toContain(shop.shopifyDomain);
  });

  it("still-PROCESSING drop hitting /summary redirects via routeForDrop", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const a = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    await makeBinding(prisma, a.id, { reviewState: "ACCEPTED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const result = await loadSummary(drop.id);
    expect(result).toBeInstanceOf(Response);
    const res = result as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `/app/drops/${drop.id}/processing`,
    );
  });

  it("PROCESSING with pending review redirects to /review", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const a = await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFIED" });
    await makeBinding(prisma, a.id, { reviewState: "PENDING_REVIEW" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const result = await loadSummary(drop.id);
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).headers.get("Location")).toBe(
      `/app/drops/${drop.id}/review`,
    );
  });

  it("foreign-shop dropId → 404", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shopB.id, { state: "COMPLETED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    await expect(loadSummary(drop.id)).rejects.toMatchObject({ status: 404 });
  });
});
