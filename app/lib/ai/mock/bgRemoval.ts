import { logger } from "../../logger";
import { copyObject as realCopyObject, keyFromAnchored } from "../../r2/storage";
import type { BgRemovalAdapter, BrandCanvas } from "../types";

// R2 copy seam — production duplicates the raw upload to the processed key so
// the mock pipeline yields a real object the Processing screen can render.
// Integration tests override with a no-op (their fake R2 is in-process already).
export interface MockBgRemovalDeps {
  copyObject: (srcKey: string, destKey: string) => Promise<void>;
}

let injectedDeps: Partial<MockBgRemovalDeps> | null = null;

export function __setMockBgRemovalDeps(deps: Partial<MockBgRemovalDeps>): void {
  injectedDeps = deps;
}

export function __resetMockBgRemovalDeps(): void {
  injectedDeps = null;
}

function resolveDeps(): MockBgRemovalDeps {
  return {
    copyObject: injectedDeps?.copyObject ?? realCopyObject,
  };
}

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

    // Derive a bare R2 key matching the documented scheme. The input is a
    // signed URL (worker passes signGet(asset.r2KeyRaw)); naive string
    // replacement preserves the host + query and stores a full URL as the key,
    // which then round-trips into signGet doubled. Anchor on `shops/...` so we
    // always emit a bare key.
    const rawR2Key = keyFromAnchored(imageUrl);
    if (!rawR2Key) {
      throw new Error(
        `MockBgRemovalAdapter: could not derive R2 key from imageUrl`,
      );
    }
    const processedR2Key = rawR2Key
      .replace("/raw/", "/processed/")
      .replace(/\.[^.]+$/, ".png");

    // Duplicate the raw object to the processed key so the merchant sees a real
    // image on the Processing screen and downstream stages (classify, bind) can
    // fetch real bytes. The live adapter writes composed bytes; the mock has
    // nothing to compose, so a server-side copy is the closest faithful stub.
    // Swallow failure: tests using an in-process R2 stub provide their own
    // injected copyObject (and would surface failures there); a real-R2 outage
    // here shouldn't strand the asset because the rest of the pipeline operates
    // on key strings, not bytes.
    try {
      await resolveDeps().copyObject(rawR2Key, processedR2Key);
    } catch (err) {
      // Soft-fail: the mock is dev-only and the rest of the pipeline operates
      // on key strings rather than bytes, so an R2 hiccup here shouldn't
      // strand the asset. The missing-object will surface as a broken
      // thumbnail, which is strictly better than a failed asset.
      logger.warn(
        { err, rawR2Key, processedR2Key },
        "MockBgRemovalAdapter: copyObject failed",
      );
    }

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
