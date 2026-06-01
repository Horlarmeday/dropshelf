import { describe, expect, it } from "vitest";

import { canTransitionAsset } from "../assetMachine";
import type { AssetPipelineStatus } from "../types";

const ALL_STATES: ReadonlyArray<AssetPipelineStatus> = [
  "PENDING_UPLOAD",
  "UPLOADED",
  "BG_REMOVING",
  "BG_REMOVED",
  "CLASSIFYING",
  "CLASSIFIED",
  "BINDING_TO_SHOPIFY",
  "BOUND",
  "REJECTED",
  "FAILED",
];

const TERMINAL: ReadonlyArray<AssetPipelineStatus> = ["BOUND", "REJECTED", "FAILED"];

// The legal edges in (from, to) form. PERMANENT_FAILURE is enumerated as the
// `* -> FAILED` rows below (excluding PENDING_UPLOAD and the terminals).
const LEGAL_EDGES: ReadonlyArray<readonly [AssetPipelineStatus, AssetPipelineStatus]> = [
  ["PENDING_UPLOAD", "UPLOADED"],
  ["UPLOADED", "BG_REMOVING"],
  ["BG_REMOVING", "BG_REMOVED"],
  ["BG_REMOVING", "FAILED"],
  ["BG_REMOVING", "REJECTED"],
  ["BG_REMOVED", "CLASSIFYING"],
  ["BG_REMOVED", "FAILED"],
  ["CLASSIFYING", "CLASSIFIED"],
  ["CLASSIFYING", "FAILED"],
  ["CLASSIFIED", "BINDING_TO_SHOPIFY"],
  ["CLASSIFIED", "REJECTED"],
  ["CLASSIFIED", "FAILED"],
  ["BINDING_TO_SHOPIFY", "BOUND"],
  ["BINDING_TO_SHOPIFY", "FAILED"],
  // Issue #18 — Review Queue Reject can terminate an asset parked at
  // BINDING_TO_SHOPIFY by #17's bind-failure routing.
  ["BINDING_TO_SHOPIFY", "REJECTED"],
  ["UPLOADED", "FAILED"],
];

describe("canTransitionAsset", () => {
  describe("legal edges", () => {
    it.each(LEGAL_EDGES)("%s → %s is legal", (from, to) => {
      expect(canTransitionAsset(from, to)).toBe(true);
    });
  });

  describe("illegal edges (matrix)", () => {
    const legalSet = new Set(LEGAL_EDGES.map(([f, t]) => `${f}->${t}`));
    const allPairs: ReadonlyArray<readonly [AssetPipelineStatus, AssetPipelineStatus]> =
      ALL_STATES.flatMap((f) => ALL_STATES.map((t) => [f, t] as const));
    const illegalPairs = allPairs.filter(
      ([f, t]) => !legalSet.has(`${f}->${t}`),
    );

    it.each(illegalPairs)("illegal: %s → %s returns false", (from, to) => {
      expect(canTransitionAsset(from, to)).toBe(false);
    });
  });

  describe("PENDING_UPLOAD → FAILED is illegal", () => {
    it("upload abandonment is not a pipeline failure", () => {
      expect(canTransitionAsset("PENDING_UPLOAD", "FAILED")).toBe(false);
    });
  });

  describe("terminal states accept no transitions", () => {
    it.each(TERMINAL)("%s → any state is illegal", (from) => {
      for (const to of ALL_STATES) {
        expect(canTransitionAsset(from, to)).toBe(false);
      }
    });

    it("BOUND → FAILED is illegal (terminal beats PERMANENT_FAILURE)", () => {
      expect(canTransitionAsset("BOUND", "FAILED")).toBe(false);
    });

    it("REJECTED → FAILED is illegal", () => {
      expect(canTransitionAsset("REJECTED", "FAILED")).toBe(false);
    });

    it("FAILED → FAILED is illegal (self-loop)", () => {
      expect(canTransitionAsset("FAILED", "FAILED")).toBe(false);
    });
  });

  describe("PERMANENT_FAILURE only legal from non-terminal pipeline states", () => {
    it.each([
      "UPLOADED",
      "BG_REMOVING",
      "BG_REMOVED",
      "CLASSIFYING",
      "CLASSIFIED",
      "BINDING_TO_SHOPIFY",
    ] as const)("%s → FAILED is legal", (from) => {
      expect(canTransitionAsset(from, "FAILED")).toBe(true);
    });

    it("BG_REMOVED → FAILED is legal", () => {
      expect(canTransitionAsset("BG_REMOVED", "FAILED")).toBe(true);
    });
  });

  describe("MERCHANT_REJECTED is legal from CLASSIFIED and BINDING_TO_SHOPIFY", () => {
    it.each([
      "PENDING_UPLOAD",
      "UPLOADED",
      "BG_REMOVED",
      "CLASSIFYING",
    ] as const)("%s → REJECTED is illegal", (from) => {
      expect(canTransitionAsset(from, "REJECTED")).toBe(false);
    });

    it("CLASSIFIED → REJECTED is legal", () => {
      expect(canTransitionAsset("CLASSIFIED", "REJECTED")).toBe(true);
    });

    // Issue #18 — supports rejecting an asset that #17 left parked at
    // BINDING_TO_SHOPIFY when its Binding routed to PENDING_REVIEW.
    it("BINDING_TO_SHOPIFY → REJECTED is legal (issue #18)", () => {
      expect(canTransitionAsset("BINDING_TO_SHOPIFY", "REJECTED")).toBe(true);
    });
  });
});
