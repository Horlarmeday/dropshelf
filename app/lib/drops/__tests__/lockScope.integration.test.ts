// Integration tests for lockScope — the headline drop-service function.
//
// Red phase: this file lands before app/lib/drops/lockScope.ts. Every test
// here is a contract the implementation MUST satisfy.
//
// Coverage:
//   - happy path (state, scopedProductIds, variantSnapshot shape + sort,
//     lastEditedByStaffId)
//   - atomicity (Shopify fetch throws → drop stays DRAFT, no partial writes)
//   - atomicity (state-machine throws → same)
//   - illegal state transitions (SCOPED / UPLOADING / ARCHIVED → throws
//     DropNotEditableError; drop not mutated)
//
// Uses a fake ShopifyClient passed by reference — never hits the network.

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDraftDrop } from "../createDraft";
import { lockScope } from "../lockScope";
import { DropNotEditableError } from "../errors";
import type { ShopifyClient } from "../../shopify/variantSnapshot";
import { makeDrop, makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

// Test helper — returns a fake ShopifyClient that resolves to a canned
// snapshot. The default response covers the happy-path test; individual
// tests override.
function fakeShopifyClient(
  rows: Array<{
    productId: string;
    variantId: string;
    productTitle: string;
    color: string | null;
    size: string | null;
    position: number;
  }>,
): ShopifyClient {
  return {
    async fetchVariantSnapshot() {
      return rows;
    },
  };
}

function throwingShopifyClient(err: Error): ShopifyClient {
  return {
    async fetchVariantSnapshot() {
      throw err;
    },
  };
}

// Mirrors the en.json drops.name.* shape the scope action resolves. Kept inline
// so this test exercises the name wiring without importing the i18n singleton.
const NAME_CONNECTORS = {
  join: " + ",
  andMore: (first: string, count: number) => `${first} + ${count} more`,
};

const SAMPLE_GIDS = [
  "gid://shopify/Product/1",
  "gid://shopify/Product/2",
  "gid://shopify/Product/3",
];

// 12 rows across 3 products × 4 variants each. Intentionally out-of-order
// in the source array so we can assert the implementation re-sorts.
const SAMPLE_ROWS = [
  // Product 3 first, position 4 first — to test sorting
  { productId: "gid://shopify/Product/3", variantId: "gid://shopify/ProductVariant/34", productTitle: "Tee", color: "Blue", size: "L",  position: 4 },
  { productId: "gid://shopify/Product/3", variantId: "gid://shopify/ProductVariant/33", productTitle: "Tee", color: "Red",  size: "M",  position: 3 },
  { productId: "gid://shopify/Product/3", variantId: "gid://shopify/ProductVariant/32", productTitle: "Tee", color: "Blue", size: "M",  position: 2 },
  { productId: "gid://shopify/Product/3", variantId: "gid://shopify/ProductVariant/31", productTitle: "Tee", color: "Red",  size: "S",  position: 1 },
  { productId: "gid://shopify/Product/1", variantId: "gid://shopify/ProductVariant/14", productTitle: "Hat", color: null,   size: "XL", position: 4 },
  { productId: "gid://shopify/Product/1", variantId: "gid://shopify/ProductVariant/13", productTitle: "Hat", color: null,   size: "L",  position: 3 },
  { productId: "gid://shopify/Product/1", variantId: "gid://shopify/ProductVariant/12", productTitle: "Hat", color: null,   size: "M",  position: 2 },
  { productId: "gid://shopify/Product/1", variantId: "gid://shopify/ProductVariant/11", productTitle: "Hat", color: null,   size: "S",  position: 1 },
  { productId: "gid://shopify/Product/2", variantId: "gid://shopify/ProductVariant/24", productTitle: "Mug", color: "Black",size: null, position: 4 },
  { productId: "gid://shopify/Product/2", variantId: "gid://shopify/ProductVariant/23", productTitle: "Mug", color: "White",size: null, position: 3 },
  { productId: "gid://shopify/Product/2", variantId: "gid://shopify/ProductVariant/22", productTitle: "Mug", color: "Black",size: null, position: 2 },
  { productId: "gid://shopify/Product/2", variantId: "gid://shopify/ProductVariant/21", productTitle: "Mug", color: "White",size: null, position: 1 },
];

describe("lockScope (integration)", () => {
  beforeAll(async () => {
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

  describe("happy path", () => {
    it("transitions DRAFT → SCOPED, writes scope + snapshot + lastEditedByStaffId atomically", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "creator",
        db: prisma,
        now: new Date("2026-05-23T09:00:00Z"),
      });

      const updated = await lockScope({
        dropId: draft.id,
        productGids: SAMPLE_GIDS,
        staffId: "editor",
        db: prisma,
        shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
        now: new Date("2026-05-23T10:00:00Z"),
        nameConnectors: NAME_CONNECTORS,
      });

      expect(updated.state).toBe("SCOPED");
      expect([...updated.scopedProductIds].sort()).toEqual([...SAMPLE_GIDS].sort());

      // Default name derived from the snapshot in productId order:
      // Hat (Product/1), Mug (Product/2), Tee (Product/3) → "Hat + 2 more".
      expect(updated.name).toBe("Hat + 2 more");

      const snapshot = updated.variantSnapshot as Array<Record<string, unknown>>;
      expect(Array.isArray(snapshot)).toBe(true);
      expect(snapshot).toHaveLength(12);

      // Each row carries the six required keys.
      for (const row of snapshot) {
        expect(row).toHaveProperty("productId");
        expect(row).toHaveProperty("variantId");
        expect(row).toHaveProperty("productTitle");
        expect(row).toHaveProperty("color");
        expect(row).toHaveProperty("size");
        expect(row).toHaveProperty("position");
      }

      // Sort is (productId, position) — deterministic.
      const sortKeys = snapshot.map((r) => `${r.productId}#${String(r.position).padStart(4, "0")}`);
      const sorted = [...sortKeys].sort();
      expect(sortKeys).toEqual(sorted);

      expect(updated.lastEditedByStaffId).toBe("editor");
      expect(updated.createdByStaffId).toBe("creator");
    });

    it("persists exactly what it returns (verify by re-reading from Postgres)", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "creator",
        db: prisma,
        now: new Date("2026-05-23T09:00:00Z"),
      });

      await lockScope({
        dropId: draft.id,
        productGids: SAMPLE_GIDS,
        staffId: "editor",
        db: prisma,
        shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
        now: new Date("2026-05-23T10:00:00Z"),
      });

      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: draft.id } });
      expect(reloaded.state).toBe("SCOPED");
      expect((reloaded.variantSnapshot as unknown[]).length).toBe(12);
      expect(reloaded.scopedProductIds.length).toBe(3);
    });
  });

  describe("default name generation", () => {
    it("single product → bare product title", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "creator",
        db: prisma,
        now: new Date("2026-05-23T09:00:00Z"),
      });

      const oneProductRows = SAMPLE_ROWS.filter(
        (r) => r.productId === "gid://shopify/Product/1",
      );
      const updated = await lockScope({
        dropId: draft.id,
        productGids: ["gid://shopify/Product/1"],
        staffId: "editor",
        db: prisma,
        shopifyClient: fakeShopifyClient(oneProductRows),
        now: new Date("2026-05-23T10:00:00Z"),
        nameConnectors: NAME_CONNECTORS,
      });

      expect(updated.name).toBe("Hat");
    });

    it("does NOT overwrite a name that was already set on the drop", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "creator",
        db: prisma,
        now: new Date("2026-05-23T09:00:00Z"),
      });
      // Simulate a merchant-set name on the DRAFT before scope-lock.
      await prisma.drop.update({
        where: { id: draft.id },
        data: { name: "Spring Capsule" },
      });

      const updated = await lockScope({
        dropId: draft.id,
        productGids: SAMPLE_GIDS,
        staffId: "editor",
        db: prisma,
        shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
        now: new Date("2026-05-23T10:00:00Z"),
        nameConnectors: NAME_CONNECTORS,
      });

      expect(updated.name).toBe("Spring Capsule");
      expect(updated.state).toBe("SCOPED");
    });

    it("no connectors supplied → name left null", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "creator",
        db: prisma,
        now: new Date("2026-05-23T09:00:00Z"),
      });

      const updated = await lockScope({
        dropId: draft.id,
        productGids: SAMPLE_GIDS,
        staffId: "editor",
        db: prisma,
        shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
        now: new Date("2026-05-23T10:00:00Z"),
      });

      expect(updated.name).toBeNull();
    });
  });

  describe("atomicity", () => {
    it("Shopify fetch throws → drop stays DRAFT with no partial writes", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "creator",
        db: prisma,
        now: new Date("2026-05-23T09:00:00Z"),
      });

      await expect(
        lockScope({
          dropId: draft.id,
          productGids: SAMPLE_GIDS,
          staffId: "editor",
          db: prisma,
          shopifyClient: throwingShopifyClient(new Error("network kaput")),
          now: new Date("2026-05-23T10:00:00Z"),
        }),
      ).rejects.toThrow(/network kaput/);

      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: draft.id } });
      expect(reloaded.state).toBe("DRAFT");
      expect(reloaded.scopedProductIds).toEqual([]);
      expect(reloaded.variantSnapshot).toBeNull();
      // The audit field also must NOT have been touched.
      expect(reloaded.lastEditedByStaffId).toBe("creator");
    });

    it("State Machine refuses (non-DRAFT) → drop unchanged", async () => {
      const shop = await makeShop(prisma);
      // Create a drop that's already SCOPED. The SM will refuse LOCK_SCOPE.
      const scoped = await makeDrop(prisma, shop.id, {
        state: "SCOPED",
        scopedProductIds: ["gid://shopify/Product/existing"],
        createdByStaffId: "creator",
        lastEditedByStaffId: "creator",
      });

      await expect(
        lockScope({
          dropId: scoped.id,
          productGids: SAMPLE_GIDS,
          staffId: "editor",
          db: prisma,
          shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
          now: new Date("2026-05-23T10:00:00Z"),
        }),
      ).rejects.toBeInstanceOf(DropNotEditableError);

      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: scoped.id } });
      expect(reloaded.state).toBe("SCOPED");
      expect(reloaded.scopedProductIds).toEqual(["gid://shopify/Product/existing"]);
      expect(reloaded.variantSnapshot).toBeNull();
      expect(reloaded.lastEditedByStaffId).toBe("creator");
    });
  });

  describe("illegal state transitions", () => {
    it("Drop in SCOPED already → throws DropNotEditableError", async () => {
      const shop = await makeShop(prisma);
      const scoped = await makeDrop(prisma, shop.id, { state: "SCOPED" });

      await expect(
        lockScope({
          dropId: scoped.id,
          productGids: SAMPLE_GIDS,
          staffId: "editor",
          db: prisma,
          shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
          now: new Date(),
        }),
      ).rejects.toBeInstanceOf(DropNotEditableError);
    });

    it("Drop in UPLOADING → throws DropNotEditableError", async () => {
      const shop = await makeShop(prisma);
      const uploading = await makeDrop(prisma, shop.id, { state: "UPLOADING" });

      await expect(
        lockScope({
          dropId: uploading.id,
          productGids: SAMPLE_GIDS,
          staffId: "editor",
          db: prisma,
          shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
          now: new Date(),
        }),
      ).rejects.toBeInstanceOf(DropNotEditableError);
    });

    it("Drop in ARCHIVED → throws DropNotEditableError", async () => {
      const shop = await makeShop(prisma);
      const archived = await makeDrop(prisma, shop.id, { state: "ARCHIVED" });

      await expect(
        lockScope({
          dropId: archived.id,
          productGids: SAMPLE_GIDS,
          staffId: "editor",
          db: prisma,
          shopifyClient: fakeShopifyClient(SAMPLE_ROWS),
          now: new Date(),
        }),
      ).rejects.toBeInstanceOf(DropNotEditableError);
    });
  });
});
