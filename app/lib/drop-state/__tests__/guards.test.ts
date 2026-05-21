import { describe, expect, it } from "vitest";

import { canTransition, transition } from "../dropMachine";
import { IllegalTransitionError } from "../errors";
import type {
  AssetLike,
  BindingLike,
  DropLike,
  DropTransitionContext,
} from "../types";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function asset(
  id: string,
  pipelineStatus: AssetLike["pipelineStatus"],
): AssetLike {
  return { id, pipelineStatus };
}

function binding(
  id: string,
  reviewState: BindingLike["reviewState"],
): BindingLike {
  return { id, reviewState };
}

function drop(overrides: Partial<DropLike> = {}): DropLike {
  return {
    id: "drop_1",
    state: "DRAFT",
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function ctx(
  overrides: Partial<DropTransitionContext> = {},
): DropTransitionContext {
  return {
    now: new Date("2026-01-31T00:00:00.000Z"),
    drop: drop(),
    assets: [],
    bindings: [],
    ...overrides,
  };
}

describe("guards — Drop machine", () => {
  describe("DRAFT → SCOPED has no asset/scope guard", () => {
    it("legal with zero assets (none exist yet)", () => {
      expect(canTransition("DRAFT", "SCOPED", ctx({ assets: [] }))).toBe(true);
    });
  });

  describe("UPLOADING → PROCESSING requires at least one asset", () => {
    it("rejects with zero assets", () => {
      expect(
        canTransition("UPLOADING", "PROCESSING", ctx({ assets: [] })),
      ).toBe(false);
    });

    it("accepts with one asset", () => {
      expect(
        canTransition(
          "UPLOADING",
          "PROCESSING",
          ctx({ assets: [asset("a1", "UPLOADED")] }),
        ),
      ).toBe(true);
    });

    it("transition throws IllegalTransitionError when assets is empty (PROCESS_REQUESTED)", () => {
      expect(() =>
        transition(
          drop({ state: "UPLOADING" }),
          { kind: "PROCESS_REQUESTED" },
          ctx({ assets: [] }),
        ),
      ).toThrowError(IllegalTransitionError);
    });

    it("transition throws IllegalTransitionError when assets is empty (ALL_UPLOADS_DONE)", () => {
      expect(() =>
        transition(
          drop({ state: "UPLOADING" }),
          { kind: "ALL_UPLOADS_DONE" },
          ctx({ assets: [] }),
        ),
      ).toThrowError(IllegalTransitionError);
    });
  });

  describe("PROCESSING → COMPLETED requires zero PENDING_REVIEW bindings", () => {
    it("accepts all ACCEPTED bindings", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [asset("a1", "BOUND")],
            bindings: [binding("b1", "ACCEPTED")],
          }),
        ),
      ).toBe(true);
    });

    it("accepts mixed AUTO_BOUND / CORRECTED / REJECTED bindings", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [
              asset("a1", "BOUND"),
              asset("a2", "BOUND"),
              asset("a3", "REJECTED"),
            ],
            bindings: [
              binding("b1", "AUTO_BOUND"),
              binding("b2", "CORRECTED"),
              binding("b3", "REJECTED"),
            ],
          }),
        ),
      ).toBe(true);
    });

    it("rejects when one binding is PENDING_REVIEW", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [asset("a1", "BOUND")],
            bindings: [
              binding("b1", "ACCEPTED"),
              binding("b2", "PENDING_REVIEW"),
            ],
          }),
        ),
      ).toBe(false);
    });

    it("transition throws when one binding is PENDING_REVIEW", () => {
      expect(() =>
        transition(
          drop({ state: "PROCESSING" }),
          { kind: "PIPELINE_DRAINED" },
          ctx({
            assets: [asset("a1", "BOUND")],
            bindings: [binding("b1", "PENDING_REVIEW")],
          }),
        ),
      ).toThrowError(IllegalTransitionError);
    });
  });

  describe("PROCESSING → COMPLETED requires every asset terminal", () => {
    it("rejects when one asset is still CLASSIFYING", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [asset("a1", "BOUND"), asset("a2", "CLASSIFYING")],
            bindings: [],
          }),
        ),
      ).toBe(false);
    });

    it("rejects when one asset is PENDING_UPLOAD", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [asset("a1", "PENDING_UPLOAD")],
            bindings: [],
          }),
        ),
      ).toBe(false);
    });

    it("accepts all-terminal: BOUND + REJECTED + FAILED", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [
              asset("a1", "BOUND"),
              asset("a2", "REJECTED"),
              asset("a3", "FAILED"),
            ],
            bindings: [],
          }),
        ),
      ).toBe(true);
    });

    it("accepts empty assets (vacuous truth — no assets, nothing non-terminal)", () => {
      // Empty assets list passes the all-terminal check (vacuous truth). The
      // PROCESSING -> COMPLETED edge does not have a "≥1 asset" requirement;
      // that is on UPLOADING -> PROCESSING.
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({ assets: [], bindings: [] }),
        ),
      ).toBe(true);
    });
  });

  describe("COMPLETED → ARCHIVED 30-day inactivity guard", () => {
    const updatedAt = new Date("2026-01-01T00:00:00.000Z");
    const completed = (): DropLike => drop({ state: "COMPLETED", updatedAt });

    it("rejects at 29d 23h 59m 59s after updatedAt", () => {
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS - 1000);
      expect(
        canTransition(
          "COMPLETED",
          "ARCHIVED",
          ctx({ now, drop: completed() }),
        ),
      ).toBe(false);
    });

    it("accepts at exactly 30 days after updatedAt (inclusive boundary)", () => {
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS);
      expect(
        canTransition(
          "COMPLETED",
          "ARCHIVED",
          ctx({ now, drop: completed() }),
        ),
      ).toBe(true);
    });

    it("accepts at 31 days", () => {
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS + 24 * 60 * 60 * 1000);
      expect(
        canTransition(
          "COMPLETED",
          "ARCHIVED",
          ctx({ now, drop: completed() }),
        ),
      ).toBe(true);
    });

    it("merchantInitiated=true bypasses the time guard at day 0", () => {
      const d = completed();
      const now = updatedAt;
      expect(() =>
        transition(
          d,
          { kind: "ARCHIVE", merchantInitiated: true },
          ctx({ now, drop: d }),
        ),
      ).not.toThrow();
    });

    it("transition throws when too early without merchantInitiated", () => {
      const d = completed();
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS - 1000);
      expect(() =>
        transition(d, { kind: "ARCHIVE" }, ctx({ now, drop: d })),
      ).toThrowError(IllegalTransitionError);
    });
  });
});
