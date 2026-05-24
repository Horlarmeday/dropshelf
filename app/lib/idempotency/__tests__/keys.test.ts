// Idempotency-key derivation — tdd:strict (issue #15).
//
// `idempotencyKey({ assetId, stage })` is a pure function: it derives a stable
// `${assetId}:${stage}` string passed to providers that support an idempotency
// header (fal.ai/Replicate). It must be deterministic across retries and
// collision-free across assets and stages, so a retried job reuses the exact
// key the provider already saw (one charge) while two different assets/stages
// never alias. No I/O — runs in milliseconds.

import { describe, expect, it } from "vitest";

import { idempotencyKey } from "../index";

describe("idempotencyKey", () => {
  it("is stable across two derivations for the same input (deterministic)", () => {
    const a = idempotencyKey({ assetId: "a1", stage: "bg-removal" });
    const b = idempotencyKey({ assetId: "a1", stage: "bg-removal" });
    expect(a).toBe(b);
  });

  it("differs across stages for the same asset (stage uniqueness)", () => {
    const bg = idempotencyKey({ assetId: "a1", stage: "bg-removal" });
    const classify = idempotencyKey({ assetId: "a1", stage: "classify" });
    expect(bg).not.toBe(classify);
  });

  it("differs across assets for the same stage (asset uniqueness)", () => {
    const a1 = idempotencyKey({ assetId: "a1", stage: "bg-removal" });
    const a2 = idempotencyKey({ assetId: "a2", stage: "bg-removal" });
    expect(a1).not.toBe(a2);
  });

  it("produces exactly `${assetId}:${stage}` (literal format)", () => {
    expect(idempotencyKey({ assetId: "a1", stage: "bg-removal" })).toBe(
      "a1:bg-removal",
    );
    expect(idempotencyKey({ assetId: "a1", stage: "classify" })).toBe(
      "a1:classify",
    );
    expect(idempotencyKey({ assetId: "a1", stage: "safety" })).toBe(
      "a1:safety",
    );
    expect(idempotencyKey({ assetId: "a1", stage: "bind" })).toBe("a1:bind");
  });

  it("yields an identical key across simulated retries (consistency)", () => {
    const input = { assetId: "asset-cuid-xyz", stage: "bg-removal" } as const;
    const keys = Array.from({ length: 5 }, () => idempotencyKey(input));
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe("asset-cuid-xyz:bg-removal");
  });
});
