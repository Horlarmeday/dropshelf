// Unit test for the mock VLM adapter's recording hook (issue #19).
//
// The deterministic half of "classify payload includes the relevant Product's
// references": the mock records the VlmInput it received, including hex-only
// color references, so a caller can assert the references actually reached the
// adapter (the live path renders them; the mock just proves they arrived).

import { afterEach, describe, expect, it } from "vitest";

import { MockVlmAdapter } from "../vlm";
import { __getLastVlmInput, __resetVlmRecordings } from "../vlm";

describe("MockVlmAdapter recording", () => {
  afterEach(() => {
    __resetVlmRecordings();
  });

  it("records the colorReferences it received (including hex-only)", async () => {
    const adapter = new MockVlmAdapter();
    await adapter.classifyVariant({
      imageUrl: "https://r2.example/shops/x/drops/y/processed/abc.png",
      variantTargets: [
        {
          productShopifyId: "P1",
          variantShopifyId: "V1",
          productTitle: "Tee",
          color: "Cream",
        },
      ],
      colorReferences: [
        { productShopifyId: "P1", colorLabel: "Cream", hex: "#F5F0E1" },
      ],
    });

    const recorded = __getLastVlmInput();
    expect(recorded).toBeDefined();
    expect(recorded!.colorReferences).toEqual([
      { productShopifyId: "P1", colorLabel: "Cream", hex: "#F5F0E1" },
    ]);
  });

  it("reset clears recordings", async () => {
    const adapter = new MockVlmAdapter();
    await adapter.classifyVariant({
      imageUrl: "https://r2.example/shops/x/drops/y/processed/abc.png",
      variantTargets: [
        { productShopifyId: "P1", variantShopifyId: "V1", productTitle: "Tee", color: "Cream" },
      ],
    });
    expect(__getLastVlmInput()).toBeDefined();
    __resetVlmRecordings();
    expect(__getLastVlmInput()).toBeUndefined();
  });
});
