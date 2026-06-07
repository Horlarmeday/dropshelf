// Unit tests for the Admin deep-link builders (issue #20).

import { describe, expect, it } from "vitest";

import { buildAdminProductsUrl, numericIdFromGid } from "../adminUrl";

const SHOP = "cool-merch.myshopify.com";

describe("numericIdFromGid", () => {
  it("extracts the trailing numeric id from a product GID", () => {
    expect(numericIdFromGid("gid://shopify/Product/123456789")).toBe(
      "123456789",
    );
  });

  it("returns null for a GID without a trailing number", () => {
    expect(numericIdFromGid("gid://shopify/Product/")).toBeNull();
    expect(numericIdFromGid("not-a-gid")).toBeNull();
  });
});

describe("buildAdminProductsUrl", () => {
  it("returns the products list when no products are supplied", () => {
    expect(buildAdminProductsUrl(SHOP)).toBe(
      `https://${SHOP}/admin/products`,
    );
  });

  it("deep-links to a single product by numeric id", () => {
    expect(
      buildAdminProductsUrl(SHOP, ["gid://shopify/Product/987"]),
    ).toBe(`https://${SHOP}/admin/products/987`);
  });

  it("falls back to the list when multiple products are supplied", () => {
    expect(
      buildAdminProductsUrl(SHOP, [
        "gid://shopify/Product/1",
        "gid://shopify/Product/2",
      ]),
    ).toBe(`https://${SHOP}/admin/products`);
  });

  it("falls back to the list when the single GID has no numeric id", () => {
    expect(buildAdminProductsUrl(SHOP, ["bogus"])).toBe(
      `https://${SHOP}/admin/products`,
    );
  });
});
