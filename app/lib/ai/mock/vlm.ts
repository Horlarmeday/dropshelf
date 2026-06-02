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

    const target = input.variantTargets[0];

    const productShopifyId =
      override?.productShopifyId ?? target.productShopifyId;
    const variantShopifyId =
      override?.variantShopifyId ?? target.variantShopifyId;
    const color = override?.color ?? target.color;
    const role = override?.role ?? "HERO";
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
