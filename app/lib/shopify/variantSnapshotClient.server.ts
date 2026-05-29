// Server-only factory for the variant-snapshot Shopify client.
//
// Lives in a `.server.ts` module because it transitively imports
// `app/lib/shopify-client.ts`, which reads `shopify.app.toml` via `node:fs`
// at module init. Route files (which Vite bundles for both server and
// client) MUST NOT import this from the top level of a module that the
// browser also evaluates — they import it from route loaders/actions only,
// and the `.server.ts` suffix tells Vite to strip it from the client bundle.
//
// The pure projection (`fetchVariantSnapshotWithClient`, `ShopifyClient`,
// query strings, row shape) stays in `variantSnapshot.ts` and remains
// client-safe so types can be shared across the route's loader and component.

import { clientForShop } from "../shopify-client";

import {
  fetchVariantSnapshotWithClient,
  type GraphqlClient,
  type ShopifyClient,
} from "./variantSnapshot";

export async function clientForShopVariantSnapshot(
  shopId: string,
): Promise<ShopifyClient> {
  const admin = await clientForShop(shopId);
  const graphql: GraphqlClient = {
    async request(query, variables) {
      const result = await admin.query<unknown>(query, variables);
      return { data: result.data };
    },
  };
  return {
    async fetchVariantSnapshot(productGids) {
      return fetchVariantSnapshotWithClient(productGids, graphql);
    },
  };
}
