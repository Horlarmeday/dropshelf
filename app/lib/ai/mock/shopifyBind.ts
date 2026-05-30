import type { ShopifyBindAdapter, BindInput } from "../types";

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

    // Dev-only: a single env flag flips the adapter into "always throw a 4xx"
    // mode so a developer can boot the worker, run a Drop, and observe the
    // bind-failure routing in Postgres (issue #17 Smoke 4). Reads at call
    // time (not at module load) so toggling the env between worker restarts
    // takes effect without rebuild. Never honored by the live adapter and
    // never affects automated tests (those use __setBindErrorFor).
    if (process.env.MOCK_BIND_ALWAYS_FAIL === "1") {
      throw Object.assign(new Error("variant not found"), { statusCode: 404 });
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
