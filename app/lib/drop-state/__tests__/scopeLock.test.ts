import { describe, expect, it } from "vitest";

import { ScopeLockedError } from "../errors";
import { assertScopeMutationAllowed } from "../guards";
import type { AssetLike, DropLike } from "../types";

function asset(
  id: string,
  pipelineStatus: AssetLike["pipelineStatus"],
): AssetLike {
  return { id, pipelineStatus };
}

function drop(overrides: Partial<DropLike> = {}): DropLike {
  return {
    id: "drop_under_test",
    state: "UPLOADING",
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

describe("assertScopeMutationAllowed", () => {
  it("does not throw when assets list is empty", () => {
    expect(() => assertScopeMutationAllowed(drop(), [])).not.toThrow();
  });

  it("does not throw when all assets are PENDING_UPLOAD", () => {
    expect(() =>
      assertScopeMutationAllowed(drop(), [
        asset("a1", "PENDING_UPLOAD"),
        asset("a2", "PENDING_UPLOAD"),
      ]),
    ).not.toThrow();
  });

  it("throws ScopeLockedError when one asset is at UPLOADED", () => {
    expect(() =>
      assertScopeMutationAllowed(drop(), [
        asset("a1", "PENDING_UPLOAD"),
        asset("a2", "UPLOADED"),
      ]),
    ).toThrowError(ScopeLockedError);
  });

  it("error contains dropId and the single blocking asset id", () => {
    try {
      assertScopeMutationAllowed(drop({ id: "drop_42" }), [
        asset("a1", "PENDING_UPLOAD"),
        asset("a2", "UPLOADED"),
      ]);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ScopeLockedError);
      const e = err as ScopeLockedError;
      expect(e.dropId).toBe("drop_42");
      expect(e.lockedByAssetIds).toEqual(["a2"]);
    }
  });

  it("lockedByAssetIds lists every blocking asset, not just the first", () => {
    try {
      assertScopeMutationAllowed(drop(), [
        asset("a1", "PENDING_UPLOAD"),
        asset("a2", "UPLOADED"),
        asset("a3", "BG_REMOVING"),
        asset("a4", "PENDING_UPLOAD"),
        asset("a5", "CLASSIFIED"),
        asset("a6", "BOUND"),
      ]);
      expect.unreachable("should have thrown");
    } catch (err) {
      const e = err as ScopeLockedError;
      expect(e.lockedByAssetIds).toEqual(["a2", "a3", "a5", "a6"]);
    }
  });

  it.each([
    "UPLOADED",
    "BG_REMOVING",
    "BG_REMOVED",
    "CLASSIFYING",
    "CLASSIFIED",
    "BINDING_TO_SHOPIFY",
    "BOUND",
    "REJECTED",
    "FAILED",
  ] as const)("asset at %s locks scope", (pipelineStatus) => {
    expect(() =>
      assertScopeMutationAllowed(drop(), [asset("a1", pipelineStatus)]),
    ).toThrowError(ScopeLockedError);
  });

  it("ScopeLockedError is an Error subclass", () => {
    try {
      assertScopeMutationAllowed(drop(), [asset("a1", "UPLOADED")]);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(ScopeLockedError);
      expect((err as ScopeLockedError).name).toBe("ScopeLockedError");
    }
  });
});
