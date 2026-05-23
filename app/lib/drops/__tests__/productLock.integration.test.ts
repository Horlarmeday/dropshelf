// Integration tests for the product-lock conflict rule.
//
// Rule (PRD §"Drop Scope & Color References", refined here):
//   - Active = any DropState except ARCHIVED.
//   - DRAFT counts as active: a product already reserved in another DRAFT
//     blocks a second drop from locking it. Without this, merchants could
//     spawn two parallel half-finished drops on the same product, which
//     ambiguates the "snapshot is the VLM's target set" contract.
//   - ARCHIVED frees the product; it can be picked up by a new drop.
//
// The error (ProductLockConflictError) carries enough structure for the route
// to render per-product banners naming the offending drop.

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDraftDrop } from "../createDraft";
import { lockScope } from "../lockScope";
import { ProductLockConflictError } from "../errors";
import type { ShopifyClient } from "../../shopify/variantSnapshot";
import { makeDrop, makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

const PRODUCT_1 = "gid://shopify/Product/1";
const PRODUCT_2 = "gid://shopify/Product/2";

const TRIVIAL_ROWS = (gids: readonly string[]) =>
  gids.map((gid, idx) => ({
    productId: gid,
    variantId: `gid://shopify/ProductVariant/${idx}`,
    productTitle: `Product ${idx}`,
    color: null,
    size: null,
    position: 1,
  }));

function fakeClient(gids: readonly string[]): ShopifyClient {
  return {
    async fetchVariantSnapshot(productGids: readonly string[]) {
      return TRIVIAL_ROWS(productGids.length > 0 ? productGids : gids);
    },
  };
}

describe("lockScope — product-lock conflict (integration)", () => {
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

  it("throws ProductLockConflictError when product is in another SCOPED drop", async () => {
    const shop = await makeShop(prisma);
    const dropA = await makeDrop(prisma, shop.id, {
      state: "SCOPED",
      name: "Spring Collection",
      scopedProductIds: [PRODUCT_1],
    });
    const dropB = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff",
      db: prisma,
      now: new Date(),
    });

    try {
      await lockScope({
        dropId: dropB.id,
        productGids: [PRODUCT_1],
        staffId: "staff",
        db: prisma,
        shopifyClient: fakeClient([PRODUCT_1]),
        now: new Date(),
      });
      throw new Error("expected ProductLockConflictError");
    } catch (err) {
      expect(err).toBeInstanceOf(ProductLockConflictError);
      const conflicts = (err as ProductLockConflictError).conflicts;
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({
        productGid: PRODUCT_1,
        dropId: dropA.id,
        dropName: "Spring Collection",
        dropState: "SCOPED",
      });
    }

    // DropB stays in DRAFT — nothing was persisted.
    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: dropB.id } });
    expect(reloaded.state).toBe("DRAFT");
    expect(reloaded.scopedProductIds).toEqual([]);
  });

  it("lists all conflicting drops when a single product overlaps multiple actives", async () => {
    const shop = await makeShop(prisma);
    const dropA = await makeDrop(prisma, shop.id, {
      state: "SCOPED",
      scopedProductIds: [PRODUCT_1],
    });
    const dropB = await makeDrop(prisma, shop.id, {
      state: "UPLOADING",
      scopedProductIds: [PRODUCT_1, PRODUCT_2],
    });
    const dropC = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff",
      db: prisma,
      now: new Date(),
    });

    try {
      await lockScope({
        dropId: dropC.id,
        productGids: [PRODUCT_1],
        staffId: "staff",
        db: prisma,
        shopifyClient: fakeClient([PRODUCT_1]),
        now: new Date(),
      });
      throw new Error("expected ProductLockConflictError");
    } catch (err) {
      expect(err).toBeInstanceOf(ProductLockConflictError);
      const conflicts = (err as ProductLockConflictError).conflicts;
      const dropIds = conflicts.map((c) => c.dropId).sort();
      expect(dropIds).toEqual([dropA.id, dropB.id].sort());
    }
  });

  it("conflict against UPLOADING / PROCESSING / COMPLETED drops still throws (all are active)", async () => {
    const shop = await makeShop(prisma);
    for (const state of ["UPLOADING", "PROCESSING", "COMPLETED"] as const) {
      await prisma.$executeRawUnsafe(
        'TRUNCATE TABLE "AuditLog", "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
      );
      const shopFresh = await makeShop(prisma);
      await makeDrop(prisma, shopFresh.id, {
        state,
        scopedProductIds: [PRODUCT_1],
      });
      const draft = await createDraftDrop({
        shopId: shopFresh.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });

      await expect(
        lockScope({
          dropId: draft.id,
          productGids: [PRODUCT_1],
          staffId: "staff",
          db: prisma,
          shopifyClient: fakeClient([PRODUCT_1]),
          now: new Date(),
        }),
      ).rejects.toBeInstanceOf(ProductLockConflictError);
    }
    void shop;
  });

  it("conflict against an ARCHIVED drop does NOT throw — archived drops free their products", async () => {
    const shop = await makeShop(prisma);
    await makeDrop(prisma, shop.id, {
      state: "ARCHIVED",
      scopedProductIds: [PRODUCT_1],
    });
    const draft = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff",
      db: prisma,
      now: new Date(),
    });

    const result = await lockScope({
      dropId: draft.id,
      productGids: [PRODUCT_1],
      staffId: "staff",
      db: prisma,
      shopifyClient: fakeClient([PRODUCT_1]),
      now: new Date(),
    });
    expect(result.state).toBe("SCOPED");
    expect(result.scopedProductIds).toEqual([PRODUCT_1]);
  });

  it("DRAFT counts as active for lock purposes (prevents parallel half-finished drops)", async () => {
    const shop = await makeShop(prisma);
    // Drop A is still DRAFT but has scopedProductIds populated (which the
    // wizard could conceivably allow even before lock — though our happy
    // path always sets it in the same transaction as the LOCK_SCOPE
    // transition. Here we pin the rule by direct seed.)
    const dropA = await prisma.drop.create({
      data: {
        shopId: shop.id,
        state: "DRAFT",
        scopedProductIds: [PRODUCT_1],
      },
    });
    const dropB = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff",
      db: prisma,
      now: new Date(),
    });

    await expect(
      lockScope({
        dropId: dropB.id,
        productGids: [PRODUCT_1],
        staffId: "staff",
        db: prisma,
        shopifyClient: fakeClient([PRODUCT_1]),
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(ProductLockConflictError);
    void dropA;
  });

  it("does not flag a product against the drop being locked itself (self-overlap is fine)", async () => {
    // Edge case: if a draft has been pre-populated with scopedProductIds (an
    // earlier "save partial scope" UX, hypothetical) and the merchant locks
    // the same GIDs, that's not a conflict.
    const shop = await makeShop(prisma);
    const draft = await prisma.drop.create({
      data: {
        shopId: shop.id,
        state: "DRAFT",
        scopedProductIds: [PRODUCT_1],
      },
    });

    const result = await lockScope({
      dropId: draft.id,
      productGids: [PRODUCT_1],
      staffId: "staff",
      db: prisma,
      shopifyClient: fakeClient([PRODUCT_1]),
      now: new Date(),
    });
    expect(result.state).toBe("SCOPED");
  });

  it("conflict scope is per-shop — another shop's active drop does NOT conflict", async () => {
    const shopA = await makeShop(prisma);
    const shopB = await makeShop(prisma);
    await makeDrop(prisma, shopA.id, {
      state: "SCOPED",
      scopedProductIds: [PRODUCT_1],
    });
    const draftB = await createDraftDrop({
      shopId: shopB.id,
      staffId: "staff",
      db: prisma,
      now: new Date(),
    });

    const result = await lockScope({
      dropId: draftB.id,
      productGids: [PRODUCT_1],
      staffId: "staff",
      db: prisma,
      shopifyClient: fakeClient([PRODUCT_1]),
      now: new Date(),
    });
    expect(result.state).toBe("SCOPED");
  });
});
