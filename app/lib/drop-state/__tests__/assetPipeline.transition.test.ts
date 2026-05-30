import { describe, expect, it } from "vitest";

import { transitionAsset } from "../assetMachine";
import { IllegalTransitionError } from "../errors";
import type { AssetLike, AssetPipelineEvent, AssetPipelineStatus } from "../types";

function asset(pipelineStatus: AssetPipelineStatus): AssetLike {
  return { id: "asset_under_test", pipelineStatus };
}

describe("transitionAsset", () => {
  describe("happy path", () => {
    it("PENDING_UPLOAD → UPLOADED → … → BOUND chains correctly", () => {
      const sequence: ReadonlyArray<{
        from: AssetPipelineStatus;
        event: AssetPipelineEvent;
        to: AssetPipelineStatus;
      }> = [
        { from: "PENDING_UPLOAD", event: { kind: "UPLOAD_COMPLETE" }, to: "UPLOADED" },
        { from: "UPLOADED", event: { kind: "BG_REMOVAL_STARTED" }, to: "BG_REMOVING" },
        { from: "BG_REMOVING", event: { kind: "BG_REMOVAL_DONE" }, to: "BG_REMOVED" },
        { from: "BG_REMOVED", event: { kind: "CLASSIFY_STARTED" }, to: "CLASSIFYING" },
        { from: "CLASSIFYING", event: { kind: "CLASSIFY_DONE" }, to: "CLASSIFIED" },
        { from: "CLASSIFIED", event: { kind: "BIND_STARTED" }, to: "BINDING_TO_SHOPIFY" },
        { from: "BINDING_TO_SHOPIFY", event: { kind: "BIND_DONE" }, to: "BOUND" },
      ];
      for (const { from, event, to } of sequence) {
        expect(transitionAsset(asset(from), event)).toBe(to);
      }
    });
  });

  describe("MERCHANT_REJECTED", () => {
    it("CLASSIFIED → REJECTED on MERCHANT_REJECTED", () => {
      expect(
        transitionAsset(asset("CLASSIFIED"), { kind: "MERCHANT_REJECTED" }),
      ).toBe<AssetPipelineStatus>("REJECTED");
    });

    // BINDING_TO_SHOPIFY → REJECTED was added in #18 to support the Review
    // Queue rejecting a binding whose asset was parked at BINDING_TO_SHOPIFY
    // by #17's bind-failure routing.
    it("MERCHANT_REJECTED from BINDING_TO_SHOPIFY → REJECTED (issue #18)", () => {
      expect(
        transitionAsset(asset("BINDING_TO_SHOPIFY"), { kind: "MERCHANT_REJECTED" }),
      ).toBe<AssetPipelineStatus>("REJECTED");
    });

    it.each([
      "PENDING_UPLOAD",
      "UPLOADED",
      "BG_REMOVING",
      "BG_REMOVED",
      "CLASSIFYING",
    ] as const)("MERCHANT_REJECTED from %s throws IllegalTransitionError", (from) => {
      expect(() =>
        transitionAsset(asset(from), { kind: "MERCHANT_REJECTED" }),
      ).toThrowError(IllegalTransitionError);
    });
  });

  describe("PERMANENT_FAILURE", () => {
    it.each([
      "UPLOADED",
      "BG_REMOVING",
      "BG_REMOVED",
      "CLASSIFYING",
      "CLASSIFIED",
      "BINDING_TO_SHOPIFY",
    ] as const)("PERMANENT_FAILURE from %s → FAILED", (from) => {
      expect(
        transitionAsset(asset(from), { kind: "PERMANENT_FAILURE" }),
      ).toBe<AssetPipelineStatus>("FAILED");
    });

    it("PERMANENT_FAILURE from PENDING_UPLOAD throws (upload abandonment)", () => {
      expect(() =>
        transitionAsset(asset("PENDING_UPLOAD"), { kind: "PERMANENT_FAILURE" }),
      ).toThrowError(IllegalTransitionError);
    });

    it.each(["BOUND", "REJECTED", "FAILED"] as const)(
      "PERMANENT_FAILURE from terminal %s throws",
      (from) => {
        expect(() =>
          transitionAsset(asset(from), { kind: "PERMANENT_FAILURE" }),
        ).toThrowError(IllegalTransitionError);
      },
    );
  });

  describe("terminal states are immovable", () => {
    const allEvents: AssetPipelineEvent[] = [
      { kind: "UPLOAD_COMPLETE" },
      { kind: "BG_REMOVAL_STARTED" },
      { kind: "BG_REMOVAL_DONE" },
      { kind: "CLASSIFY_STARTED" },
      { kind: "CLASSIFY_DONE" },
      { kind: "BIND_STARTED" },
      { kind: "BIND_DONE" },
      { kind: "MERCHANT_REJECTED" },
      { kind: "PERMANENT_FAILURE" },
    ];

    it.each(["BOUND", "REJECTED", "FAILED"] as const)(
      "every event from %s throws",
      (from) => {
        for (const event of allEvents) {
          expect(() => transitionAsset(asset(from), event)).toThrowError(
            IllegalTransitionError,
          );
        }
      },
    );
  });

  describe("immutability", () => {
    it("does not mutate the input asset", () => {
      const a = Object.freeze(asset("PENDING_UPLOAD")) as AssetLike;
      const next = transitionAsset(a, { kind: "UPLOAD_COMPLETE" });
      expect(next).toBe<AssetPipelineStatus>("UPLOADED");
      expect(a.pipelineStatus).toBe<AssetPipelineStatus>("PENDING_UPLOAD");
    });
  });

  describe("error fields", () => {
    it("IllegalTransitionError carries from, to (derived from event), and reason", () => {
      try {
        transitionAsset(asset("PENDING_UPLOAD"), { kind: "BIND_STARTED" });
        expect.unreachable("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(IllegalTransitionError);
        const e = err as IllegalTransitionError;
        expect(e.from).toBe<AssetPipelineStatus>("PENDING_UPLOAD");
        expect(typeof e.reason).toBe("string");
        expect(e.reason.length).toBeGreaterThan(0);
      }
    });
  });

  describe("wrong-event-from-state", () => {
    it("UPLOAD_COMPLETE from UPLOADED is illegal (already uploaded)", () => {
      expect(() =>
        transitionAsset(asset("UPLOADED"), { kind: "UPLOAD_COMPLETE" }),
      ).toThrowError(IllegalTransitionError);
    });

    it("BG_REMOVAL_DONE from CLASSIFYING is illegal (out of order)", () => {
      expect(() =>
        transitionAsset(asset("CLASSIFYING"), { kind: "BG_REMOVAL_DONE" }),
      ).toThrowError(IllegalTransitionError);
    });
  });
});
