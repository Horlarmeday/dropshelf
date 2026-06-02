// Unit tests for the DropScopeList's pure helpers.
//
// We can't render Polaris Web Components in the current test infra (no
// JSDOM env, no @testing-library/react, no custom-element shim). The
// missing-color-ref logic and the variant-count tally are pure data
// transformations, so we extract them as standalone functions in
// `dropScopeList.helpers.ts` and unit-test those.
//
// Documented gap: full component rendering (event handlers, badge
// visibility, remove-button gating on state) requires a follow-up infra
// task to bring JSDOM + Web-Component shims online. See PR description.

import { describe, expect, it } from "vitest";

import {
  computeMissingColorRefCount,
  computeVariantCountByProduct,
  listMissingColorRefs,
  type ColorReferenceRow,
  type VariantSnapshotRow,
} from "../dropScopeList.helpers";

const PRODUCT_1 = "gid://shopify/Product/1";
const PRODUCT_2 = "gid://shopify/Product/2";

const SNAPSHOT: VariantSnapshotRow[] = [
  { productId: PRODUCT_1, variantId: "v11", productTitle: "Tee", color: "Red",   size: "S", position: 1 },
  { productId: PRODUCT_1, variantId: "v12", productTitle: "Tee", color: "Red",   size: "M", position: 2 },
  { productId: PRODUCT_1, variantId: "v13", productTitle: "Tee", color: "Blue",  size: "S", position: 3 },
  { productId: PRODUCT_2, variantId: "v21", productTitle: "Mug", color: null,    size: null, position: 1 },
  { productId: PRODUCT_2, variantId: "v22", productTitle: "Mug", color: "White", size: null, position: 2 },
];

describe("dropScopeList helpers", () => {
  describe("computeVariantCountByProduct", () => {
    it("counts variants per product across the snapshot", () => {
      const counts = computeVariantCountByProduct(SNAPSHOT);
      expect(counts.get(PRODUCT_1)).toBe(3);
      expect(counts.get(PRODUCT_2)).toBe(2);
    });

    it("returns an empty map for an empty snapshot", () => {
      expect(computeVariantCountByProduct([]).size).toBe(0);
    });
  });

  describe("computeMissingColorRefCount", () => {
    it("counts only variants with non-null color that have no matching reference", () => {
      const refs: ColorReferenceRow[] = [
        { productShopifyId: PRODUCT_1, colorLabel: "Red" },
        // Blue and White are missing.
      ];
      const counts = computeMissingColorRefCount(SNAPSHOT, refs);
      // Product 1: Red is covered, Blue is missing → 1.
      expect(counts.get(PRODUCT_1)).toBe(1);
      // Product 2: null color is ignored; White is missing → 1.
      expect(counts.get(PRODUCT_2)).toBe(1);
    });

    it("returns 0 when every colored variant has a matching reference", () => {
      const refs: ColorReferenceRow[] = [
        { productShopifyId: PRODUCT_1, colorLabel: "Red" },
        { productShopifyId: PRODUCT_1, colorLabel: "Blue" },
        { productShopifyId: PRODUCT_2, colorLabel: "White" },
      ];
      const counts = computeMissingColorRefCount(SNAPSHOT, refs);
      expect(counts.get(PRODUCT_1) ?? 0).toBe(0);
      expect(counts.get(PRODUCT_2) ?? 0).toBe(0);
    });

    it("ignores variants whose color is null (no badge for size-only products)", () => {
      const colorlessSnapshot: VariantSnapshotRow[] = [
        { productId: PRODUCT_1, variantId: "v1", productTitle: "Hat", color: null, size: "S", position: 1 },
        { productId: PRODUCT_1, variantId: "v2", productTitle: "Hat", color: null, size: "M", position: 2 },
      ];
      const counts = computeMissingColorRefCount(colorlessSnapshot, []);
      expect(counts.get(PRODUCT_1) ?? 0).toBe(0);
    });

    it("dedupes the same missing color across variants — Red missing on 5 variants counts as 1", () => {
      const dupeSnapshot: VariantSnapshotRow[] = Array.from({ length: 5 }, (_, i) => ({
        productId: PRODUCT_1,
        variantId: `v${i}`,
        productTitle: "Tee",
        color: "Red",
        size: `S${i}`,
        position: i + 1,
      }));
      const counts = computeMissingColorRefCount(dupeSnapshot, []);
      expect(counts.get(PRODUCT_1)).toBe(1);
    });

    it("scopes the reference match to the same productId — Red on product A does NOT cover Red on product B", () => {
      const snapshot: VariantSnapshotRow[] = [
        { productId: PRODUCT_1, variantId: "v1", productTitle: "A", color: "Red", size: null, position: 1 },
        { productId: PRODUCT_2, variantId: "v2", productTitle: "B", color: "Red", size: null, position: 1 },
      ];
      const refs: ColorReferenceRow[] = [
        { productShopifyId: PRODUCT_1, colorLabel: "Red" },
      ];
      const counts = computeMissingColorRefCount(snapshot, refs);
      expect(counts.get(PRODUCT_1) ?? 0).toBe(0);
      expect(counts.get(PRODUCT_2)).toBe(1);
    });
  });

  describe("listMissingColorRefs", () => {
    it("returns one entry per distinct missing (product, color) with labels", () => {
      const refs: ColorReferenceRow[] = [
        { productShopifyId: PRODUCT_1, colorLabel: "Red" },
      ];
      const missing = listMissingColorRefs(SNAPSHOT, refs);
      expect(missing).toEqual([
        { productShopifyId: PRODUCT_1, productTitle: "Tee", colorLabel: "Blue" },
        { productShopifyId: PRODUCT_2, productTitle: "Mug", colorLabel: "White" },
      ]);
    });

    it("dedupes a color repeated across variants to a single entry", () => {
      const dupeSnapshot: VariantSnapshotRow[] = Array.from({ length: 5 }, (_, i) => ({
        productId: PRODUCT_1,
        variantId: `v${i}`,
        productTitle: "Tee",
        color: "Red",
        size: `S${i}`,
        position: i + 1,
      }));
      const missing = listMissingColorRefs(dupeSnapshot, []);
      expect(missing).toEqual([
        { productShopifyId: PRODUCT_1, productTitle: "Tee", colorLabel: "Red" },
      ]);
    });

    it("ignores null-color variants and fully-covered colors", () => {
      const refs: ColorReferenceRow[] = [
        { productShopifyId: PRODUCT_1, colorLabel: "Red" },
        { productShopifyId: PRODUCT_1, colorLabel: "Blue" },
        { productShopifyId: PRODUCT_2, colorLabel: "White" },
      ];
      expect(listMissingColorRefs(SNAPSHOT, refs)).toEqual([]);
    });

    it("scopes coverage per product — Red on A does not cover Red on B", () => {
      const snapshot: VariantSnapshotRow[] = [
        { productId: PRODUCT_1, variantId: "v1", productTitle: "A", color: "Red", size: null, position: 1 },
        { productId: PRODUCT_2, variantId: "v2", productTitle: "B", color: "Red", size: null, position: 1 },
      ];
      const refs: ColorReferenceRow[] = [
        { productShopifyId: PRODUCT_1, colorLabel: "Red" },
      ];
      expect(listMissingColorRefs(snapshot, refs)).toEqual([
        { productShopifyId: PRODUCT_2, productTitle: "B", colorLabel: "Red" },
      ]);
    });
  });
});
