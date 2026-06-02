// Integration tests for POST /app/api/drops/:dropId/color-references (issue
// #19). Real Postgres. Shopify auth mocked.
//
// The JIT capture modal's persistence endpoint: a merchant hex paste or
// eyedropped pixel becomes a ColorReference with the right provenance, but only
// for a product that's actually in the Drop's scope and only with a valid hex.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeDrop, makeShop } from "../../lib/test/factories";

const authenticateAdmin = vi.hoisted(() => vi.fn());
vi.mock("../../shopify.server", () => ({
  authenticate: { admin: (request: Request) => authenticateAdmin(request) },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

const P1 = "gid://shopify/Product/P1";

function postJson(dropId: string, body: Record<string, unknown>): Request {
  return new Request(
    `https://example.myshopify.com/app/api/drops/${dropId}/color-references`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

async function invoke(req: Request, dropId: string) {
  const { action } = await import("../app.api.drops.$dropId.color-references");
  return action({
    request: req,
    params: { dropId },
    context: {},
  } as unknown as Parameters<typeof action>[0]);
}

describe("POST /app/api/drops/:dropId/color-references (issue #19)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "ColorReference", "Drop", "Shop" RESTART IDENTITY CASCADE',
    );
    authenticateAdmin.mockReset();
  });

  async function seed() {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, {
      state: "SCOPED",
      scopedProductIds: [P1],
    });
    return { shop, drop };
  }

  it("hex paste → MERCHANT_HEX row, normalized hex", async () => {
    const { shop, drop } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invoke(
      postJson(drop.id, {
        productShopifyId: P1,
        colorLabel: "Sage",
        hex: "#9CAF88",
        source: "MERCHANT_HEX",
      }),
      drop.id,
    );
    expect(res.status).toBe(200);

    const rows = await prisma.colorReference.findMany({ where: { shopId: shop.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      productShopifyId: P1,
      colorLabel: "Sage",
      hex: "#9caf88", // normalized lowercase
      source: "MERCHANT_HEX",
    });
  });

  it("eyedropper → MERCHANT_EYEDROPPER provenance", async () => {
    const { shop, drop } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invoke(
      postJson(drop.id, {
        productShopifyId: P1,
        colorLabel: "Cream",
        hex: "#f5f0e1",
        source: "MERCHANT_EYEDROPPER",
      }),
      drop.id,
    );
    expect(res.status).toBe(200);

    const row = await prisma.colorReference.findFirstOrThrow({
      where: { shopId: shop.id, colorLabel: "Cream" },
    });
    expect(row.source).toBe("MERCHANT_EYEDROPPER");
  });

  it("invalid hex → 400, no row", async () => {
    const { shop, drop } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invoke(
      postJson(drop.id, {
        productShopifyId: P1,
        colorLabel: "Sage",
        hex: "green",
        source: "MERCHANT_HEX",
      }),
      drop.id,
    );
    expect(res.status).toBe(400);
    expect(await prisma.colorReference.count({ where: { shopId: shop.id } })).toBe(0);
  });

  it("product not in scope → 400, no row", async () => {
    const { shop, drop } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invoke(
      postJson(drop.id, {
        productShopifyId: "gid://shopify/Product/OTHER",
        colorLabel: "Sage",
        hex: "#9CAF88",
        source: "MERCHANT_HEX",
      }),
      drop.id,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("product_not_in_scope");
  });

  it("invalid source → 400", async () => {
    const { shop, drop } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invoke(
      postJson(drop.id, {
        productShopifyId: P1,
        colorLabel: "Sage",
        hex: "#9CAF88",
        source: "AUTO_FROM_CONFIRMED_BINDING", // not a merchant capture source
      }),
      drop.id,
    );
    expect(res.status).toBe(400);
  });

  it("foreign-shop drop → 404", async () => {
    const { drop } = await seed();
    const other = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: other.shopifyDomain } });

    const res = await invoke(
      postJson(drop.id, {
        productShopifyId: P1,
        colorLabel: "Sage",
        hex: "#9CAF88",
        source: "MERCHANT_HEX",
      }),
      drop.id,
    );
    expect(res.status).toBe(404);
  });

  it("re-capture overwrites the merchant's own earlier value", async () => {
    const { shop, drop } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    await invoke(
      postJson(drop.id, { productShopifyId: P1, colorLabel: "Sage", hex: "#111111", source: "MERCHANT_HEX" }),
      drop.id,
    );

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    await invoke(
      postJson(drop.id, { productShopifyId: P1, colorLabel: "Sage", hex: "#9CAF88", source: "MERCHANT_EYEDROPPER" }),
      drop.id,
    );

    const rows = await prisma.colorReference.findMany({ where: { shopId: shop.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].hex).toBe("#9caf88");
    expect(rows[0].source).toBe("MERCHANT_EYEDROPPER");
  });
});
