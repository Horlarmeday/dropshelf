// Integration tests for backfillColorReference (issue #19, ADR 0002). Real
// Postgres.
//
// "A confirmed binding (after merchant review) may auto-populate the reference
// for that color/Product if none exists." → create-if-absent:
//   - no prior reference for (shop, product, color) → exactly one row with
//     source AUTO_FROM_CONFIRMED_BINDING and the sampled hex
//   - a reference ALREADY exists (merchant or otherwise) → no new row, the
//     existing row is NOT overwritten (provenance + hex preserved)
//   - idempotent on the unique key: a double call leaves exactly one row, no
//     duplicate-key crash
//
// The endpoint-level wiring (sampling the photo, mapping CORRECTED variant →
// color) is proven separately in app/routes/__tests__/api.bindings.accept.*.
// Here we test the pure-ish helper that the endpoint calls inside its
// transaction.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeColorReference, makeShop } from "../../test/factories";
import { backfillColorReference } from "../backfill";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

describe("backfillColorReference (integration)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
  });

  it("no prior reference → exactly one AUTO row with the sampled hex", async () => {
    const shop = await makeShop(prisma);

    await prisma.$transaction((tx) =>
      backfillColorReference({
        tx,
        shopId: shop.id,
        productShopifyId: "gid://shopify/Product/P1",
        colorLabel: "Sage",
        hex: "#9CAF88",
      }),
    );

    const rows = await prisma.colorReference.findMany({
      where: { shopId: shop.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      productShopifyId: "gid://shopify/Product/P1",
      colorLabel: "Sage",
      hex: "#9CAF88",
      source: "AUTO_FROM_CONFIRMED_BINDING",
    });
  });

  it("reference already exists (merchant) → no new row, no overwrite", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "gid://shopify/Product/P1", "Sage", {
      source: "MERCHANT_HEX",
      hex: "#123456",
    });

    await prisma.$transaction((tx) =>
      backfillColorReference({
        tx,
        shopId: shop.id,
        productShopifyId: "gid://shopify/Product/P1",
        colorLabel: "Sage",
        hex: "#9CAF88", // a different, auto-sampled hex
      }),
    );

    const rows = await prisma.colorReference.findMany({
      where: { shopId: shop.id },
    });
    expect(rows).toHaveLength(1);
    // Merchant provenance + hex untouched.
    expect(rows[0].source).toBe("MERCHANT_HEX");
    expect(rows[0].hex).toBe("#123456");
  });

  it("idempotent double call → exactly one row, no crash", async () => {
    const shop = await makeShop(prisma);

    const call = () =>
      prisma.$transaction((tx) =>
        backfillColorReference({
          tx,
          shopId: shop.id,
          productShopifyId: "gid://shopify/Product/P1",
          colorLabel: "Cream",
          hex: "#F5F0E1",
        }),
      );

    await call();
    await call();

    const rows = await prisma.colorReference.findMany({
      where: { shopId: shop.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("AUTO_FROM_CONFIRMED_BINDING");
  });

  it("distinct colors on the same product each get their own row", async () => {
    const shop = await makeShop(prisma);

    for (const [colorLabel, hex] of [
      ["Sage", "#9CAF88"],
      ["Cream", "#F5F0E1"],
    ] as const) {
      await prisma.$transaction((tx) =>
        backfillColorReference({
          tx,
          shopId: shop.id,
          productShopifyId: "gid://shopify/Product/P1",
          colorLabel,
          hex,
        }),
      );
    }

    const rows = await prisma.colorReference.findMany({
      where: { shopId: shop.id },
      orderBy: { colorLabel: "asc" },
    });
    expect(rows.map((r) => r.colorLabel)).toEqual(["Cream", "Sage"]);
  });
});
