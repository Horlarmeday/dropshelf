// Integration tests for resolveForVLM (issue #19, ADR 0002). Real Postgres.
//
// resolveForVLM returns the *active* ColorReference per (product, color) for a
// set of scoped products, honoring provenance precedence:
//   - merchant-provided (MERCHANT_HEX | MERCHANT_SWATCH_UPLOAD |
//     MERCHANT_EYEDROPPER) wins over AUTO_FROM_CONFIRMED_BINDING
//   - among equal provenance, newer (updatedAt) wins
//
// The @@unique([shopId, productShopifyId, colorLabel]) constraint means a
// merchant row and an auto row can't coexist for the SAME tuple, so the
// merchant-beats-auto rule is exercised at the comparator level (pickActive)
// with in-memory rows, plus a DB-level scope-filter / hex-only / absent test.
//
// This is the single selection rule classify uses — the resolver returns a
// shape ({ productShopifyId, colorLabel, hex?, imageR2Key? }) the classify
// payload consumes directly, so hex-only references are NOT dropped.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type ColorReference } from "@prisma/client";

import { makeColorReference, makeShop } from "../../test/factories";
import { pickActive, resolveForVLM } from "../resolveForVLM";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

// Minimal in-memory ColorReference for comparator tests. Only the fields
// pickActive reads need to be real.
function row(
  overrides: Partial<ColorReference> & Pick<ColorReference, "source">,
): ColorReference {
  const now = new Date();
  return {
    id: `id-${Math.random().toString(36).slice(2)}`,
    shopId: "shop",
    productShopifyId: "P",
    colorLabel: "Sage",
    hex: null,
    swatchR2Key: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("pickActive (comparator)", () => {
  it("merchant beats auto", () => {
    const auto = row({ source: "AUTO_FROM_CONFIRMED_BINDING", hex: "#111111" });
    const merchant = row({ source: "MERCHANT_HEX", hex: "#9CAF88" });
    expect(pickActive([auto, merchant])).toBe(merchant);
    // Order-independent.
    expect(pickActive([merchant, auto])).toBe(merchant);
  });

  it("among same provenance, newer (updatedAt) wins", () => {
    const older = row({
      source: "AUTO_FROM_CONFIRMED_BINDING",
      hex: "#aaaaaa",
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const newer = row({
      source: "AUTO_FROM_CONFIRMED_BINDING",
      hex: "#bbbbbb",
      updatedAt: new Date("2026-02-01T00:00:00Z"),
    });
    expect(pickActive([older, newer])).toBe(newer);
    expect(pickActive([newer, older])).toBe(newer);
  });

  it("all merchant variants outrank auto", () => {
    const auto = row({ source: "AUTO_FROM_CONFIRMED_BINDING" });
    for (const source of [
      "MERCHANT_HEX",
      "MERCHANT_SWATCH_UPLOAD",
      "MERCHANT_EYEDROPPER",
    ] as const) {
      const merchant = row({ source });
      expect(pickActive([auto, merchant])).toBe(merchant);
    }
  });

  it("single row is returned as-is", () => {
    const only = row({ source: "AUTO_FROM_CONFIRMED_BINDING" });
    expect(pickActive([only])).toBe(only);
  });
});

describe("resolveForVLM (integration)", () => {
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

  it("only-auto reference → included with its hex", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "P1", "Sage", {
      source: "AUTO_FROM_CONFIRMED_BINDING",
      hex: "#9CAF88",
    });

    const refs = await resolveForVLM(prisma, shop.id, ["P1"]);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      productShopifyId: "P1",
      colorLabel: "Sage",
      hex: "#9CAF88",
    });
  });

  it("hex-only reference (no swatchR2Key) is included — the gap classify dropped", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "P1", "Cream", {
      source: "MERCHANT_HEX",
      hex: "#F5F0E1",
      swatchR2Key: null,
    });

    const refs = await resolveForVLM(prisma, shop.id, ["P1"]);
    expect(refs).toHaveLength(1);
    expect(refs[0].hex).toBe("#F5F0E1");
    expect(refs[0].imageR2Key).toBeUndefined();
  });

  it("swatch-image reference carries imageR2Key", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "P1", "Navy", {
      source: "MERCHANT_SWATCH_UPLOAD",
      swatchR2Key: "shops/x/refs/navy.png",
    });

    const refs = await resolveForVLM(prisma, shop.id, ["P1"]);
    expect(refs).toHaveLength(1);
    expect(refs[0].imageR2Key).toBe("shops/x/refs/navy.png");
  });

  it("a (product, color) with no reference is absent from the result", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "P1", "Sage", {
      source: "MERCHANT_HEX",
      hex: "#9CAF88",
    });

    const refs = await resolveForVLM(prisma, shop.id, ["P1"]);
    // Only Sage resolves; "Cream" was never seeded.
    expect(refs.map((r) => r.colorLabel)).toEqual(["Sage"]);
  });

  it("scope filter: only references for the requested products are returned", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "P1", "Sage", {
      source: "MERCHANT_HEX",
      hex: "#9CAF88",
    });
    await makeColorReference(prisma, shop.id, "P2", "Sage", {
      source: "MERCHANT_HEX",
      hex: "#111111",
    });

    const refs = await resolveForVLM(prisma, shop.id, ["P1"]);
    expect(refs).toHaveLength(1);
    expect(refs[0].productShopifyId).toBe("P1");
  });

  it("empty product set → empty result (no query blowup)", async () => {
    const shop = await makeShop(prisma);
    const refs = await resolveForVLM(prisma, shop.id, []);
    expect(refs).toEqual([]);
  });
});
