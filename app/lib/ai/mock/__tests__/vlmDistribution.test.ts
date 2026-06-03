// Unit test for the mock VLM adapter's per-asset distribution.
//
// Regression guard for the "auto-bind collapses every photo onto the first
// variant / all HERO / identical altText" symptom: the old mock always returned
// variantTargets[0] + HERO, so a drop with N photos and N variants produced N
// identical bindings. The mock now hashes the assetId to spread photos across
// the variant targets deterministically (stable across retries, varied
// photo-to-photo).

import { describe, expect, it } from "vitest";

import { MockVlmAdapter } from "../vlm";

const VARIANTS = [
  { productShopifyId: "P1", variantShopifyId: "V1", productTitle: "Tee", color: "Cream" },
  { productShopifyId: "P1", variantShopifyId: "V2", productTitle: "Tee", color: "Navy" },
  { productShopifyId: "P1", variantShopifyId: "V3", productTitle: "Tee", color: "Olive" },
  { productShopifyId: "P1", variantShopifyId: "V4", productTitle: "Tee", color: "Rust" },
];

function urlFor(assetId: string): string {
  return `https://r2.example/shops/x/drops/y/processed/${assetId}.png`;
}

describe("MockVlmAdapter per-asset distribution", () => {
  it("spreads distinct photos across more than one variant", async () => {
    const adapter = new MockVlmAdapter();
    // These four ids hash to all four distinct variants (v0..v3) — a real
    // cuid spreads similarly; see the implementation's FNV-1a hash.
    const assetIds = ["aid0", "aid1", "aid2", "aid3"];

    const results = await Promise.all(
      assetIds.map((id) =>
        adapter.classifyVariant({ imageUrl: urlFor(id), variantTargets: VARIANTS }),
      ),
    );

    const variants = new Set(results.map((r) => r.variantShopifyId));
    expect(variants.size).toBeGreaterThan(1);

    // altText tracks the chosen variant's colour, so it varies too.
    const altTexts = new Set(results.map((r) => r.altText));
    expect(altTexts.size).toBeGreaterThan(1);
  });

  it("is stable across retries for the same assetId", async () => {
    const adapter = new MockVlmAdapter();
    const first = await adapter.classifyVariant({
      imageUrl: urlFor("stable9999"),
      variantTargets: VARIANTS,
    });
    const second = await adapter.classifyVariant({
      imageUrl: urlFor("stable9999"),
      variantTargets: VARIANTS,
    });

    expect(second.variantShopifyId).toBe(first.variantShopifyId);
    expect(second.role).toBe(first.role);
    expect(second.altText).toBe(first.altText);
  });

  it("does not always return HERO", async () => {
    const adapter = new MockVlmAdapter();
    const assetIds = Array.from({ length: 12 }, (_, i) => `asset${i}xyz`);

    const roles = await Promise.all(
      assetIds.map(async (id) => {
        const r = await adapter.classifyVariant({
          imageUrl: urlFor(id),
          variantTargets: VARIANTS,
        });
        return r.role;
      }),
    );

    expect(roles).toContain("GALLERY");
  });

  it("honours an explicit override regardless of the assetId hash", async () => {
    const { __setVlmResponseFor, __resetVlmOverrides } = await import("../vlm");
    __resetVlmOverrides();
    __setVlmResponseFor("pinned123", {
      variantShopifyId: "V4",
      role: "HERO",
      altText: "pinned",
    });

    const adapter = new MockVlmAdapter();
    const r = await adapter.classifyVariant({
      imageUrl: urlFor("pinned123"),
      variantTargets: VARIANTS,
    });

    expect(r.variantShopifyId).toBe("V4");
    expect(r.role).toBe("HERO");
    expect(r.altText).toBe("pinned");
    __resetVlmOverrides();
  });
});
