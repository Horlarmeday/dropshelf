import type { VlmAdapter, VlmInput } from "../types";

interface VlmResponseOverride {
  productShopifyId?: string;
  variantShopifyId?: string;
  color?: string;
  role?: "HERO" | "GALLERY";
  confidence?: number;
  altText?: string;
  costCents?: number;
}

const overrides = new Map<string, VlmResponseOverride>();

// Recording hook (issue #19): the mock captures the VlmInput of every call so a
// test can assert the classify payload actually carried the color references
// (the deterministic half of "classify payload includes the Product's
// references"). Last-call wins for the common single-call assertion; the full
// list is available for multi-call cases.
const recordedInputs: VlmInput[] = [];

export function __getRecordedVlmInputs(): readonly VlmInput[] {
  return recordedInputs;
}

export function __getLastVlmInput(): VlmInput | undefined {
  return recordedInputs[recordedInputs.length - 1];
}

export function __resetVlmRecordings(): void {
  recordedInputs.length = 0;
}

export function __setVlmResponseFor(
  assetId: string,
  response: VlmResponseOverride,
): void {
  overrides.set(assetId, response);
}

export function __resetVlmOverrides(): void {
  overrides.clear();
}

export class MockVlmAdapter implements VlmAdapter {
  async classifyVariant(input: VlmInput) {
    recordedInputs.push(input);
    if (!input.imageUrl || typeof input.imageUrl !== "string") {
      throw new Error("MockVlmAdapter: imageUrl must be a non-empty string");
    }
    if (
      !input.variantTargets ||
      !Array.isArray(input.variantTargets) ||
      input.variantTargets.length === 0
    ) {
      throw new Error(
        "MockVlmAdapter: variantTargets must be a non-empty array",
      );
    }

    const assetId = extractAssetId(input.imageUrl);
    const override = assetId ? overrides.get(assetId) : undefined;

    // Deterministically spread photos across the variant targets instead of
    // always picking variantTargets[0]. A real VLM classifies each photo to a
    // different variant; the old mock collapsed every photo in a drop onto the
    // first variant (all bindings same variant, all HERO, identical altText),
    // which made the auto-bind output indistinguishable from a bug. We hash the
    // assetId so the mapping is stable across retries (same asset → same
    // variant/role) yet varies photo-to-photo. A test that needs an exact value
    // still pins it via __setVlmResponseFor.
    const seed = assetId ? hashString(assetId) : 0;
    const target = input.variantTargets[seed % input.variantTargets.length];

    // Role: the mock can't see sibling photos (each classify call is
    // independent), so it can't enforce "exactly one HERO per variant". Instead
    // it derives the role from the same assetId hash — roughly a third land on
    // HERO, the rest GALLERY — so the auto-bind output shows a realistic mix
    // rather than every binding being HERO.
    const derivedRole: "HERO" | "GALLERY" =
      seed % 3 === 0 ? "HERO" : "GALLERY";

    const productShopifyId =
      override?.productShopifyId ?? target.productShopifyId;
    const variantShopifyId =
      override?.variantShopifyId ?? target.variantShopifyId;
    const color = override?.color ?? target.color;
    const role = override?.role ?? derivedRole;
    const confidence = override?.confidence ?? 0.95;
    const altText =
      override?.altText ??
      `${target.color} ${target.productTitle} — ${role === "HERO" ? "hero" : "gallery"} shot`;
    const costCents = override?.costCents ?? 2;

    return {
      productShopifyId,
      variantShopifyId,
      color,
      role,
      confidence,
      altText,
      costCents,
    };
  }
}

function extractAssetId(url: string): string | null {
  const pathOnly = url.split("?")[0];
  const match = pathOnly.match(/\/([a-z0-9]+)\.[a-z]+$/i);
  return match ? match[1] : null;
}

// Small stable string hash (FNV-1a, 32-bit). Returns a non-negative int so a
// given assetId always maps to the same variant/role across retries.
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
