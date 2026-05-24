// LiveShopifyBindAdapter — the real Shopify CDN bind (issue #14).
//
// Implements the ShopifyBindAdapter contract from #13 with real network I/O,
// going through the canonical `clientForShop` factory (never importing the
// Shopify SDK directly). Flow per bind:
//   1. Idempotency precheck: if a prior attempt already created media
//      (existingShopifyMediaId), confirm it still exists via node(id) and
//      short-circuit — no duplicate media on retry.
//   2. Mint a short-lived signed R2 URL for the processed cutout.
//   3. productUpdate with the signed URL as originalSource — Shopify pulls the
//      bytes directly from R2 (bytes never traverse this process). productUpdate
//      replaces the deprecated productCreateMedia and is additive (unlike
//      productSet, which would replace-and-delete the product's other media).
//   4. Recover the new MediaImage id from the response and poll it to READY.
//   5. HERO only: productVariantAppendMedia to set the variant's media. GALLERY
//      leaves the media on the product gallery, shared across variants.
//
// Shopify doesn't meter per-media for MVP, so costCents is always 0.

import { setTimeout as delay } from "node:timers/promises";

import {
  clientForShop as realClientForShop,
  type ShopifyAdminClient,
  type ShopifyTransport,
} from "../../shopify-client";
import { signGet as realSignGet } from "../../r2/storage";
import { ShopifyBindError, type ShopifyUserError } from "../errors";
import type { ShopifyBindAdapter, BindInput } from "../types";

// ─────────────────────────────────────────────────────────────────────────
// GraphQL operations (Admin API 2026-01). Verified against shopify.dev:
//   - productCreateMedia is DEPRECATED in 2026-01 → use productUpdate.
//   - productUpdate.media is additive ("new media to be added").
//   - originalSource accepts a direct public external URL (our signed R2 URL).
//   - productVariantAppendMedia is current (not deprecated) for variant media.
//   - Media interface exposes id/alt/status directly; node(id) needs the
//     concrete `... on MediaImage` fragment.
// ─────────────────────────────────────────────────────────────────────────

const PRODUCT_UPDATE = /* GraphQL */ `
  mutation BindProductMedia($product: ProductUpdateInput!, $media: [CreateMediaInput!]) {
    productUpdate(product: $product, media: $media) {
      product {
        id
        media(first: 250, sortKey: CREATED_AT, reverse: true) {
          nodes { id alt status mediaContentType }
        }
      }
      userErrors { field message }
    }
  }
`;

const MEDIA_BY_ID = /* GraphQL */ `
  query MediaById($id: ID!) {
    node(id: $id) {
      id
      ... on MediaImage { id status }
    }
  }
`;

const VARIANT_APPEND_MEDIA = /* GraphQL */ `
  mutation AttachVariantMedia($productId: ID!, $variantMedia: [ProductVariantAppendMediaInput!]!) {
    productVariantAppendMedia(productId: $productId, variantMedia: $variantMedia) {
      productVariants { id }
      userErrors { field message }
    }
  }
`;

// Media readiness poll budget: variant-append fails if the media isn't READY.
const READY_POLL_BUDGET_MS = 30_000;
const READY_POLL_INTERVAL_MS = 750;

// ─────────────────────────────────────────────────────────────────────────
// Response shapes
// ─────────────────────────────────────────────────────────────────────────

interface MediaNode {
  id: string;
  alt: string | null;
  status: string;
  mediaContentType: string;
}

interface ProductUpdateData {
  productUpdate: {
    product: { id: string; media: { nodes: MediaNode[] } } | null;
    userErrors: ShopifyUserError[];
  };
}

interface MediaByIdData {
  node: { id: string; status?: string } | null;
}

interface VariantAppendData {
  productVariantAppendMedia: {
    productVariants: Array<{ id: string }> | null;
    userErrors: ShopifyUserError[];
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Dependency seam — production wires the real factory + R2; tests inject
// fakes (a transport-backed client and a deterministic signed URL).
// ─────────────────────────────────────────────────────────────────────────

export interface LiveBindDeps {
  clientFactory: (
    shopId: string,
  ) => { shopId: string; __transport: ShopifyTransport } | Promise<ShopifyAdminClient>;
  signGet: (key: string, opts: { ttlSeconds: number }) => Promise<string>;
  log?: (line: string) => void;
}

let injectedDeps: Partial<LiveBindDeps> | null = null;

export function __setLiveBindDeps(deps: Partial<LiveBindDeps>): void {
  injectedDeps = deps;
}

export function __resetLiveBindDeps(): void {
  injectedDeps = null;
}

async function resolveClient(shopId: string): Promise<ShopifyAdminClient> {
  const factory = injectedDeps?.clientFactory;
  if (factory) {
    const built = factory(shopId);
    if (built instanceof Promise) return built;
    // Test seam returns { shopId, __transport } → build a real client over it.
    return realClientForShop(built.shopId, { __transport: built.__transport, __log: injectedDeps?.log });
  }
  return realClientForShop(shopId, injectedDeps?.log ? { __log: injectedDeps.log } : {});
}

function resolveSignGet(): (key: string, opts: { ttlSeconds: number }) => Promise<string> {
  return injectedDeps?.signGet ?? ((key, opts) => realSignGet(key, opts));
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

function filenameFromKey(key: string): string {
  const pathOnly = key.split("?")[0];
  const last = pathOnly.split("/").pop();
  return last && last.length > 0 ? last : "image.png";
}

function throwIfUserErrors(stage: string, userErrors: readonly ShopifyUserError[]): void {
  if (userErrors.length > 0) {
    const messages = userErrors.map((e) => e.message).join("; ");
    throw new ShopifyBindError(`${stage}: ${messages}`, userErrors);
  }
}

// Find the media this bind just created: newest-first response, match on the
// alt we set, fall back to the newest node.
function pickCreatedMedia(nodes: MediaNode[], altText: string): MediaNode {
  if (nodes.length === 0) {
    throw new ShopifyBindError("productUpdate returned no media nodes");
  }
  return nodes.find((n) => n.alt === altText) ?? nodes[0];
}

// ─────────────────────────────────────────────────────────────────────────
// Adapter
// ─────────────────────────────────────────────────────────────────────────

export class LiveShopifyBindAdapter implements ShopifyBindAdapter {
  async bind(input: BindInput): Promise<{ shopifyMediaId: string; costCents: number }> {
    const client = await resolveClient(input.shopId);

    // 1. Idempotency precheck.
    if (input.existingShopifyMediaId) {
      const existing = await client.query<MediaByIdData>(MEDIA_BY_ID, {
        id: input.existingShopifyMediaId,
      });
      if (existing.data.node !== null) {
        return { shopifyMediaId: input.existingShopifyMediaId, costCents: 0 };
      }
      // Media gone on Shopify's side → fall through to a fresh bind.
    }

    // 2. Mint a short-lived signed R2 URL (Shopify pulls within seconds; pad
    //    for cold-start clock skew).
    const signGet = resolveSignGet();
    const signedUrl = await signGet(input.processedR2Key, { ttlSeconds: 600 });

    // 3. productUpdate with the signed URL as originalSource.
    const updateRes = await client.mutate<ProductUpdateData>(PRODUCT_UPDATE, {
      product: { id: input.productShopifyId },
      media: [
        {
          alt: input.altText,
          mediaContentType: "IMAGE",
          originalSource: signedUrl,
          // filename: filenameFromKey(input.processedR2Key),
        },
      ],
    });
    throwIfUserErrors("productUpdate", updateRes.data.productUpdate.userErrors);

    const product = updateRes.data.productUpdate.product;
    if (product === null) {
      throw new ShopifyBindError("productUpdate returned a null product");
    }
    const created = pickCreatedMedia(product.media.nodes, input.altText);
    const mediaId = created.id;

    // 4. Poll to READY before any variant-append (append fails on not-ready
    //    media). Skip the poll if the create response already reports READY.
    if (created.status !== "READY") {
      await this.pollUntilReady(client, mediaId);
    }

    // 5. HERO → attach to the variant. GALLERY → media stays on the product.
    if (input.role === "HERO") {
      const appendRes = await client.mutate<VariantAppendData>(VARIANT_APPEND_MEDIA, {
        productId: input.productShopifyId,
        variantMedia: [{ variantId: input.variantShopifyId, mediaIds: [mediaId] }],
      });
      throwIfUserErrors(
        "productVariantAppendMedia",
        appendRes.data.productVariantAppendMedia.userErrors,
      );
    }

    return { shopifyMediaId: mediaId, costCents: 0 };
  }

  private async pollUntilReady(client: ShopifyAdminClient, mediaId: string): Promise<void> {
    const deadline = Date.now() + READY_POLL_BUDGET_MS;
    while (Date.now() < deadline) {
      const res = await client.query<MediaByIdData>(MEDIA_BY_ID, { id: mediaId });
      const status = res.data.node?.status;
      if (status === "READY") return;
      if (status === "FAILED") {
        throw new ShopifyBindError(`media ${mediaId} failed processing on Shopify`);
      }
      await delay(READY_POLL_INTERVAL_MS);
    }
    throw new ShopifyBindError(
      `media ${mediaId} did not reach READY within ${READY_POLL_BUDGET_MS}ms`,
    );
  }
}
