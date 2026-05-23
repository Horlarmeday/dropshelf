import type { ShopifyBindAdapter, BindInput } from "../types.js";

interface BindErrorConfig {
  error: Error;
}

const errorOverrides = new Map<string, BindErrorConfig>();

export function __setBindErrorFor(
  assetId: string,
  error: Error,
): void {
  errorOverrides.set(assetId, { error });
}

export function __resetBindOverrides(): void {
  errorOverrides.clear();
}

export class MockShopifyBindAdapter implements ShopifyBindAdapter {
  async bind(input: BindInput) {
    if (!input.shopId || typeof input.shopId !== "string") {
      throw new Error("MockShopifyBindAdapter: shopId must be a non-empty string");
    }
    if (!input.processedR2Key || typeof input.processedR2Key !== "string") {
      throw new Error(
        "MockShopifyBindAdapter: processedR2Key must be a non-empty string",
      );
    }
    if (!input.productShopifyId || !input.variantShopifyId) {
      throw new Error(
        "MockShopifyBindAdapter: productShopifyId and variantShopifyId required",
      );
    }

    const assetId = extractAssetId(input.processedR2Key);
    if (assetId) {
      const errorConfig = errorOverrides.get(assetId);
      if (errorConfig) throw errorConfig.error;
    }

    return {
      shopifyMediaId: `gid://shopify/MediaImage/mock-${assetId ?? "unknown"}`,
      costCents: 0,
    };
  }
}

function extractAssetId(key: string): string | null {
  const pathOnly = key.split("?")[0];
  const match = pathOnly.match(/\/([a-z0-9]+)\.[a-z]+$/i);
  return match ? match[1] : null;
}
