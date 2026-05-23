import type { BgRemovalAdapter, BrandCanvas } from "../types.js";

interface BgRemovalErrorConfig {
  error: Error;
  failCount: number;
}

const errorOverrides = new Map<string, BgRemovalErrorConfig>();
const callCounts = new Map<string, number>();

export function __setBgRemovalErrorFor(
  assetId: string,
  error: Error,
  failCount = Number.POSITIVE_INFINITY,
): void {
  errorOverrides.set(assetId, { error, failCount });
}

export function __resetBgRemovalOverrides(): void {
  errorOverrides.clear();
  callCounts.clear();
}

export class MockBgRemovalAdapter implements BgRemovalAdapter {
  async remove(imageUrl: string, canvas: BrandCanvas): Promise<{
    processedUrl: string;
    processedR2Key: string;
    costCents: number;
  }> {
    if (!imageUrl || typeof imageUrl !== "string") {
      throw new Error("MockBgRemovalAdapter: imageUrl must be a non-empty string");
    }
    if (!canvas || !canvas.kind) {
      throw new Error(
        "MockBgRemovalAdapter: canvas must be a BrandCanvas with a kind",
      );
    }

    const assetId = extractAssetId(imageUrl);
    if (assetId) {
      const count = (callCounts.get(assetId) ?? 0) + 1;
      callCounts.set(assetId, count);

      const config = errorOverrides.get(assetId);
      if (config && count <= config.failCount) {
        throw config.error;
      }
    }

    const processedR2Key = imageUrl
      .replace("/raw/", "/processed/")
      .replace(/\.[^.]+$/, ".png");

    return {
      processedUrl: `https://r2.example.com/${processedR2Key}`,
      processedR2Key,
      costCents: 5,
    };
  }
}

function extractAssetId(url: string): string | null {
  const pathOnly = url.split("?")[0];
  const match = pathOnly.match(/\/([a-z0-9]+)\.[a-z]+$/i);
  return match ? match[1] : null;
}
