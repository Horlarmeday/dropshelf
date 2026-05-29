// Variant snapshot fetcher — Shopify Admin GraphQL → frozen snapshot rows.
//
// Issued at scope-lock (drop transitions DRAFT → SCOPED) and never again
// for the same drop. The snapshot is the VLM's target set at classify time;
// if the snapshot is wrong here, every classification downstream binds to
// the wrong product.
//
// This module is the pure projection — query strings, row shape, and the
// thin `GraphqlClient` request seam. The shop-scoped client factory that
// wires the canonical `clientForShop(shopId)` (which needs Node-only
// modules like `node:fs`) lives in `variantSnapshotClient.server.ts` so
// route bundles importing `type ShopifyClient` stay client-safe.

// ────────────────────────────────────────────────────────────────────────
// Public contract
// ────────────────────────────────────────────────────────────────────────

export interface VariantSnapshotRow {
  readonly productId: string;
  readonly variantId: string;
  readonly productTitle: string;
  readonly color: string | null;
  readonly size: string | null;
  readonly position: number;
}

export interface ShopifyClient {
  fetchVariantSnapshot(productGids: readonly string[]): Promise<VariantSnapshotRow[]>;
}

// Thin GraphQL request seam — what `fetchVariantSnapshotWithClient` calls
// instead of the full Shopify Admin client. Tests pass a `vi.fn()` here
// and assert on the variables shape.
export interface GraphqlClient {
  request(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<{ data: unknown }>;
}

// ────────────────────────────────────────────────────────────────────────
// Query strings — kept inline so the GraphQL is reviewable next to the
// projection logic. Per Shopify Admin API docs, `variants(first: 250)` is
// the per-page maximum; pagination uses the `after: cursor` arg.
// Docs: https://shopify.dev/docs/api/admin-graphql/latest/queries/nodes
//       https://shopify.dev/docs/api/admin-graphql/latest/objects/Product#field-variants
// ────────────────────────────────────────────────────────────────────────

const QUERY_INITIAL = /* GraphQL */ `
  query DropScopeSnapshot($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        __typename
        id
        title
        variants(first: 250) {
          edges {
            node {
              id
              position
              selectedOptions { name value }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }
`;

const QUERY_PAGINATE = /* GraphQL */ `
  query DropScopeSnapshotPage($productId: ID!, $cursor: String!) {
    product(id: $productId) {
      id
      title
      variants(first: 250, after: $cursor) {
        edges {
          node {
            id
            position
            selectedOptions { name value }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

const COLOR_NAMES = new Set(["color", "colour"]);
const SIZE_NAMES = new Set(["size"]);

function pickOption(
  options: ReadonlyArray<{ name: string; value: string }>,
  matchSet: ReadonlySet<string>,
): string | null {
  for (const opt of options) {
    if (matchSet.has(opt.name.toLowerCase())) {
      return opt.value;
    }
  }
  return null;
}

// ────────────────────────────────────────────────────────────────────────
// Projection
// ────────────────────────────────────────────────────────────────────────

type RawProductNode = {
  __typename?: string;
  id: string;
  title: string;
  variants: {
    edges: Array<{
      node: {
        id: string;
        position: number;
        selectedOptions: Array<{ name: string; value: string }>;
      };
    }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
};

function projectVariantEdges(
  product: { id: string; title: string },
  edges: RawProductNode["variants"]["edges"],
): VariantSnapshotRow[] {
  return edges.map((edge) => ({
    productId: product.id,
    variantId: edge.node.id,
    productTitle: product.title,
    color: pickOption(edge.node.selectedOptions, COLOR_NAMES),
    size: pickOption(edge.node.selectedOptions, SIZE_NAMES),
    position: edge.node.position,
  }));
}

export async function fetchVariantSnapshotWithClient(
  productGids: readonly string[],
  client: GraphqlClient,
): Promise<VariantSnapshotRow[]> {
  if (productGids.length === 0) {
    return [];
  }

  const initial = await client.request(QUERY_INITIAL, { ids: productGids });
  const initialData = (initial.data ?? {}) as {
    nodes: Array<RawProductNode | null>;
  };

  const all: VariantSnapshotRow[] = [];

  for (const node of initialData.nodes) {
    if (node === null) {
      // Product not found (deleted between picker and lock). Skip silently;
      // the lockScope flow will see fewer rows than expected, which the
      // route surfaces as a generic Shopify error. We don't synthesize
      // empty rows for missing products.
      continue;
    }
    all.push(...projectVariantEdges({ id: node.id, title: node.title }, node.variants.edges));

    let pageInfo = node.variants.pageInfo;
    while (pageInfo.hasNextPage && pageInfo.endCursor !== null) {
      const next = await client.request(QUERY_PAGINATE, {
        productId: node.id,
        cursor: pageInfo.endCursor,
      });
      const nextData = (next.data ?? {}) as { product: RawProductNode };
      const page = nextData.product.variants;
      all.push(...projectVariantEdges({ id: node.id, title: node.title }, page.edges));
      pageInfo = page.pageInfo;
    }
  }

  // Deterministic sort: (productId asc, position asc).
  all.sort((a, b) => {
    if (a.productId !== b.productId) {
      return a.productId < b.productId ? -1 : 1;
    }
    return a.position - b.position;
  });
  return all;
}

