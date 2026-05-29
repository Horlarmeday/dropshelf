// Unit tests for keyFromAnchored — the helper both BG-removal adapters use to
// pull a bare R2 key out of a signed URL. Lives next to the integration tests
// but stays pure: no R2 round-trip, no env, no network. Regression coverage for
// the bug where a signed raw URL was stored as r2KeyProcessed and then re-signed
// into a doubled URL on the Processing screen thumbnails.

import { describe, expect, it } from "vitest";

import { keyFromAnchored } from "../storage";

describe("keyFromAnchored", () => {
  it("extracts the key from a signed raw URL (forcePathStyle, with query)", () => {
    const signed =
      "https://49f2b5b9fd0cc039581606d4488cc37d.r2.cloudflarestorage.com/" +
      "dropshelf-assets-test/shops/cmpshop/drops/cmpdrop/raw/cmpasset.png" +
      "?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc";
    expect(keyFromAnchored(signed)).toBe(
      "shops/cmpshop/drops/cmpdrop/raw/cmpasset.png",
    );
  });

  it("extracts the key from a processed URL", () => {
    const signed =
      "https://r2.example/dropshelf-assets-test/shops/s1/drops/d1/processed/a1.png?sig=x";
    expect(keyFromAnchored(signed)).toBe("shops/s1/drops/d1/processed/a1.png");
  });

  it("returns the input unchanged when already a bare key", () => {
    expect(keyFromAnchored("shops/s1/drops/d1/raw/a1.jpg")).toBe(
      "shops/s1/drops/d1/raw/a1.jpg",
    );
  });

  it("strips a bucket prefix even when no host is present", () => {
    expect(
      keyFromAnchored("dropshelf-assets-test/shops/s1/drops/d1/raw/a1.jpg"),
    ).toBe("shops/s1/drops/d1/raw/a1.jpg");
  });

  it("returns null for URLs that don't carry a recognizable key", () => {
    expect(keyFromAnchored("https://r2.example/some/other/path.png")).toBeNull();
    expect(keyFromAnchored("")).toBeNull();
  });

  it("survives a double-prefixed URL (the bug shape) without re-doubling", () => {
    // Pathologically, this is the broken r2KeyProcessed value that triggered
    // the investigation: a full signed URL stored as a key. The helper picks
    // out the inner `shops/.../processed/<id>.png` and discards the host +
    // bucket noise, so a subsequent signGet emits a clean URL.
    const doubled =
      "https://host.example/bucket/" +
      encodeURIComponent("https://host.example/bucket/") +
      "shops/s1/drops/d1/processed/a1.png?sig=x";
    expect(keyFromAnchored(doubled)).toBe("shops/s1/drops/d1/processed/a1.png");
  });
});
