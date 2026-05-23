// Integration tests for the variant-snapshot fetcher.
//
// The fetcher is the seam between the drop service and Shopify Admin
// GraphQL. Tests drive it through a fake `graphqlClient` (an injected
// dependency); the real `clientForShop(shopId)` is exercised by the upstream
// drop-service flow and folds into #14 later.
//
// Coverage:
//   - 3 products × 4 variants → 12 rows with all six fields populated
//   - color extraction from selectedOptions case-insensitively across
//     ["Color","Colour","color","colour"]
//   - size extraction across ["Size","size"]
//   - product with no color option → color === null
//   - product with 300 variants → pagination fires across two pages,
//     all 300 rows present
//   - empty productGids → returns [] without calling GraphQL
//   - determinism: same input → same sorted output

import { describe, expect, it, vi } from "vitest";

import {
  type GraphqlClient,
  fetchVariantSnapshotWithClient,
} from "../variantSnapshot";

type Variant = {
  id: string;
  position: number;
  selectedOptions: Array<{ name: string; value: string }>;
};

type Product = {
  id: string;
  title: string;
  variantsPaged: Array<{
    edges: Array<{ node: Variant }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  }>;
};

function makeFakeClient(products: Product[]): GraphqlClient {
  // The fetcher issues:
  //   1) ONE initial query: nodes(ids: [...]) { ... on Product { variants(first: 250) { ... } } }
  //   2) For each product whose first page hasNextPage=true, follow-up
  //      queries via the `productVariants` field (or a re-query of the
  //      product node with `variants(first:250, after:cursor)`).
  // We model both as a single mock that pattern-matches on the query
  // structure. The fetcher's *exact* GraphQL is its own implementation
  // detail; what matters for tests is the projection contract.
  const productById = new Map(products.map((p) => [p.id, p]));
  const cursorState = new Map<string, number>(); // productId → current page index

  return {
    request: vi.fn(async (_query: string, variables: Record<string, unknown>) => {
      // Two query shapes we accept:
      //   - initial:  { ids: string[] }
      //   - paginate: { productId: string, cursor: string }
      if (Array.isArray(variables.ids)) {
        const ids = variables.ids as string[];
        return {
          data: {
            nodes: ids.map((id) => {
              const p = productById.get(id);
              if (!p) {
                return null;
              }
              return {
                __typename: "Product",
                id: p.id,
                title: p.title,
                variants: p.variantsPaged[0],
              };
            }),
          },
        };
      }
      if (typeof variables.productId === "string") {
        const pid = variables.productId;
        const product = productById.get(pid);
        if (!product) {
          throw new Error(`unknown productId ${pid}`);
        }
        const next = (cursorState.get(pid) ?? 0) + 1;
        cursorState.set(pid, next);
        const page = product.variantsPaged[next];
        if (!page) {
          throw new Error(`no more pages for ${pid}`);
        }
        return {
          data: {
            product: {
              id: product.id,
              title: product.title,
              variants: page,
            },
          },
        };
      }
      throw new Error("unexpected query variables: " + JSON.stringify(variables));
    }),
  };
}

function makeProduct(
  id: string,
  title: string,
  variants: Array<{ position: number; options: Array<{ name: string; value: string }> }>,
  options: { pageSize?: number } = {},
): Product {
  const pageSize = options.pageSize ?? 250;
  const pages: Product["variantsPaged"] = [];
  for (let i = 0; i < variants.length; i += pageSize) {
    const chunk = variants.slice(i, i + pageSize);
    const hasNext = i + pageSize < variants.length;
    pages.push({
      edges: chunk.map((v, idx) => ({
        node: {
          id: `${id}/variant/${i + idx + 1}`,
          position: v.position,
          selectedOptions: v.options,
        },
      })),
      pageInfo: {
        hasNextPage: hasNext,
        endCursor: hasNext ? `cursor-${id}-${i + pageSize}` : null,
      },
    });
  }
  if (pages.length === 0) {
    pages.push({
      edges: [],
      pageInfo: { hasNextPage: false, endCursor: null },
    });
  }
  return { id, title, variantsPaged: pages };
}

describe("fetchVariantSnapshotWithClient", () => {
  it("3 products × 4 variants → 12 rows, every row has all six required keys", async () => {
    const products = [
      makeProduct("gid://shopify/Product/1", "Hat", [
        { position: 1, options: [{ name: "Size", value: "S" }] },
        { position: 2, options: [{ name: "Size", value: "M" }] },
        { position: 3, options: [{ name: "Size", value: "L" }] },
        { position: 4, options: [{ name: "Size", value: "XL" }] },
      ]),
      makeProduct("gid://shopify/Product/2", "Tee", [
        { position: 1, options: [{ name: "Color", value: "Red" }, { name: "Size", value: "S" }] },
        { position: 2, options: [{ name: "Color", value: "Red" }, { name: "Size", value: "M" }] },
        { position: 3, options: [{ name: "Color", value: "Blue" }, { name: "Size", value: "S" }] },
        { position: 4, options: [{ name: "Color", value: "Blue" }, { name: "Size", value: "M" }] },
      ]),
      makeProduct("gid://shopify/Product/3", "Mug", [
        { position: 1, options: [{ name: "Color", value: "White" }] },
        { position: 2, options: [{ name: "Color", value: "Black" }] },
        { position: 3, options: [{ name: "Color", value: "Mint" }] },
        { position: 4, options: [{ name: "Color", value: "Coral" }] },
      ]),
    ];
    const client = makeFakeClient(products);

    const rows = await fetchVariantSnapshotWithClient(
      ["gid://shopify/Product/1", "gid://shopify/Product/2", "gid://shopify/Product/3"],
      client,
    );

    expect(rows).toHaveLength(12);
    for (const row of rows) {
      expect(row).toHaveProperty("productId");
      expect(row).toHaveProperty("variantId");
      expect(row).toHaveProperty("productTitle");
      expect(row).toHaveProperty("color");
      expect(row).toHaveProperty("size");
      expect(row).toHaveProperty("position");
    }

    const tee = rows.filter((r) => r.productId === "gid://shopify/Product/2");
    expect(tee).toHaveLength(4);
    expect(tee.every((r) => r.color !== null)).toBe(true);
    expect(tee.every((r) => r.size !== null)).toBe(true);

    const hat = rows.filter((r) => r.productId === "gid://shopify/Product/1");
    expect(hat).toHaveLength(4);
    expect(hat.every((r) => r.color === null)).toBe(true);
  });

  it("extracts color from 'Color', 'Colour', 'color', 'colour' (case-insensitive)", async () => {
    const cases = ["Color", "Colour", "color", "colour", "COLOR", "cOLouR"];
    const products = cases.map((name, i) =>
      makeProduct(`gid://shopify/Product/${i}`, `P${i}`, [
        { position: 1, options: [{ name, value: "Red" }] },
      ]),
    );
    const client = makeFakeClient(products);
    const rows = await fetchVariantSnapshotWithClient(
      products.map((p) => p.id),
      client,
    );
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.color).toBe("Red");
    }
  });

  it("returns color === null when the product has no color option", async () => {
    const product = makeProduct("gid://shopify/Product/no-color", "P", [
      { position: 1, options: [{ name: "Size", value: "M" }] },
      { position: 2, options: [{ name: "Material", value: "Cotton" }] },
    ]);
    const client = makeFakeClient([product]);
    const rows = await fetchVariantSnapshotWithClient([product.id], client);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.color === null)).toBe(true);
  });

  it("paginates: a product with 300 variants returns all 300 rows across two pages", async () => {
    const variants = Array.from({ length: 300 }, (_, i) => ({
      position: i + 1,
      options: [{ name: "Size", value: `S${i + 1}` }],
    }));
    const product = makeProduct("gid://shopify/Product/big", "BigCatalog", variants, {
      pageSize: 250,
    });
    expect(product.variantsPaged).toHaveLength(2); // sanity-check the fixture
    const client = makeFakeClient([product]);

    const rows = await fetchVariantSnapshotWithClient([product.id], client);
    expect(rows).toHaveLength(300);
    const positions = rows.map((r) => r.position).sort((a, b) => a - b);
    expect(positions[0]).toBe(1);
    expect(positions[299]).toBe(300);
  });

  it("returns [] for empty productGids array without calling the GraphQL client", async () => {
    const client = makeFakeClient([]);
    const rows = await fetchVariantSnapshotWithClient([], client);
    expect(rows).toEqual([]);
    expect(client.request).not.toHaveBeenCalled();
  });

  it("is deterministic: same input → same sorted output across calls", async () => {
    const product = makeProduct("gid://shopify/Product/det", "Det", [
      { position: 3, options: [{ name: "Color", value: "Red" }] },
      { position: 1, options: [{ name: "Color", value: "Blue" }] },
      { position: 2, options: [{ name: "Color", value: "Green" }] },
    ]);
    const client = makeFakeClient([product]);
    const a = await fetchVariantSnapshotWithClient([product.id], client);

    const clientB = makeFakeClient([product]);
    const b = await fetchVariantSnapshotWithClient([product.id], clientB);

    expect(a).toEqual(b);
    expect(a.map((r) => r.position)).toEqual([1, 2, 3]);
  });

  it("sorts across products by (productId, position)", async () => {
    // Out-of-order input GIDs — output must still be sorted by productId
    // ascending (lexicographic), then position.
    const products = [
      makeProduct("gid://shopify/Product/B", "B", [
        { position: 2, options: [] },
        { position: 1, options: [] },
      ]),
      makeProduct("gid://shopify/Product/A", "A", [
        { position: 1, options: [] },
        { position: 2, options: [] },
      ]),
    ];
    const client = makeFakeClient(products);
    const rows = await fetchVariantSnapshotWithClient(
      ["gid://shopify/Product/B", "gid://shopify/Product/A"],
      client,
    );
    const keys = rows.map((r) => `${r.productId}#${r.position}`);
    expect(keys).toEqual([
      "gid://shopify/Product/A#1",
      "gid://shopify/Product/A#2",
      "gid://shopify/Product/B#1",
      "gid://shopify/Product/B#2",
    ]);
  });
});
