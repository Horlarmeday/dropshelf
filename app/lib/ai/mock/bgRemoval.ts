import type { BgRemovalAdapter, BrandCanvas } from "../types";

interface BgRemovalErrorConfig {
  error: Error;
  failCount: number;
}

interface BgRemovalMattingOverride {
  mattingConfidence?: number;
  degenerateMask?: boolean;
}

const errorOverrides = new Map<string, BgRemovalErrorConfig>();
const mattingOverrides = new Map<string, BgRemovalMattingOverride>();
const callCounts = new Map<string, number>();

export function __setBgRemovalErrorFor(
  assetId: string,
  error: Error,
  failCount = Number.POSITIVE_INFINITY,
): void {
  errorOverrides.set(assetId, { error, failCount });
}

// Drive the matting-quality branches (issue #15 policy comment) from tests:
// a low mattingConfidence forces the resulting Binding to PENDING_REVIEW, and
// degenerateMask short-circuits straight to review without spending the VLM
// call. Defaults below keep the tracer's existing happy-path behaviour.
export function __setBgRemovalMattingFor(
  assetId: string,
  override: BgRemovalMattingOverride,
): void {
  mattingOverrides.set(assetId, override);
}

export function __resetBgRemovalOverrides(): void {
  errorOverrides.clear();
  mattingOverrides.clear();
  callCounts.clear();
}

export class MockBgRemovalAdapter implements BgRemovalAdapter {
  async remove(imageUrl: string, canvas: BrandCanvas): Promise<{
    processedUrl: string;
    processedR2Key: string;
    costCents: number;
    mattingConfidence: number;
    degenerateMask: boolean;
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

    const matting = assetId ? mattingOverrides.get(assetId) : undefined;

    return {
      processedUrl: `https://r2.example.com/${processedR2Key}`,
      processedR2Key,
      costCents: 5,
      // Defaults: a clean, high-confidence matte so the existing tracer path
      // (auto-bind on high VLM confidence) is unchanged unless a test opts in.
      mattingConfidence: matting?.mattingConfidence ?? 1.0,
      degenerateMask: matting?.degenerateMask ?? false,
    };
  }
}

function extractAssetId(url: string): string | null {
  const pathOnly = url.split("?")[0];
  const match = pathOnly.match(/\/([a-z0-9]+)\.[a-z]+$/i);
  return match ? match[1] : null;
}
