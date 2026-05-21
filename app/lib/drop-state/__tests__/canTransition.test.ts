import { describe, expect, it } from "vitest";

import { canTransition } from "../dropMachine";
import type {
  AssetLike,
  BindingLike,
  DropLike,
  DropTransitionContext,
} from "../types";

const ALL_STATES = [
  "DRAFT",
  "SCOPED",
  "UPLOADING",
  "PROCESSING",
  "COMPLETED",
  "ARCHIVED",
] as const;

type State = (typeof ALL_STATES)[number];

const LEGAL_EDGES: ReadonlyArray<readonly [State, State]> = [
  ["DRAFT", "SCOPED"],
  ["SCOPED", "UPLOADING"],
  ["UPLOADING", "PROCESSING"],
  ["PROCESSING", "UPLOADING"],
  ["PROCESSING", "COMPLETED"],
  ["COMPLETED", "ARCHIVED"],
];

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function asset(
  id: string,
  pipelineStatus: AssetLike["pipelineStatus"] = "PENDING_UPLOAD",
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

function ctx(overrides: Partial<DropTransitionContext> = {}): DropTransitionContext {
  return {
    now: new Date("2026-01-31T00:00:00.000Z"),
    drop: drop(),
    assets: [],
    bindings: [],
    ...overrides,
  };
}

describe("canTransition — Drop machine", () => {
  describe("legal edges return true", () => {
    it("DRAFT → SCOPED", () => {
      expect(canTransition("DRAFT", "SCOPED", ctx())).toBe(true);
    });

    it("SCOPED → UPLOADING", () => {
      expect(canTransition("SCOPED", "UPLOADING", ctx())).toBe(true);
    });

    it("UPLOADING → PROCESSING with at least one asset", () => {
      expect(
        canTransition("UPLOADING", "PROCESSING", ctx({ assets: [asset("a1")] })),
      ).toBe(true);
    });

    it("PROCESSING → UPLOADING (backward edge for add-more-photos)", () => {
      expect(canTransition("PROCESSING", "UPLOADING", ctx())).toBe(true);
    });

    it("PROCESSING → COMPLETED when all assets terminal and no bindings pending", () => {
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
            bindings: [
              binding("b1", "AUTO_BOUND"),
              binding("b2", "ACCEPTED"),
            ],
          }),
        ),
      ).toBe(true);
    });

    it("COMPLETED → ARCHIVED at exactly 30 days of inactivity (boundary inclusive)", () => {
      const updatedAt = new Date("2026-01-01T00:00:00.000Z");
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS);
      expect(
        canTransition(
          "COMPLETED",
          "ARCHIVED",
          ctx({ now, drop: drop({ state: "COMPLETED", updatedAt }) }),
        ),
      ).toBe(true);
    });
  });

  describe("guard rejections still return false from canTransition", () => {
    it("UPLOADING → PROCESSING with zero assets", () => {
      expect(
        canTransition("UPLOADING", "PROCESSING", ctx({ assets: [] })),
      ).toBe(false);
    });

    it("PROCESSING → COMPLETED with a PENDING_REVIEW binding", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [asset("a1", "BOUND")],
            bindings: [binding("b1", "PENDING_REVIEW")],
          }),
        ),
      ).toBe(false);
    });

    it("PROCESSING → COMPLETED with a non-terminal asset", () => {
      expect(
        canTransition(
          "PROCESSING",
          "COMPLETED",
          ctx({
            assets: [asset("a1", "CLASSIFYING")],
            bindings: [],
          }),
        ),
      ).toBe(false);
    });

    it("COMPLETED → ARCHIVED at 29d 23h 59m 59s (just under boundary)", () => {
      const updatedAt = new Date("2026-01-01T00:00:00.000Z");
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS - 1000);
      expect(
        canTransition(
          "COMPLETED",
          "ARCHIVED",
          ctx({ now, drop: drop({ state: "COMPLETED", updatedAt }) }),
        ),
      ).toBe(false);
    });
  });

  describe("illegal pairs return false", () => {
    const legalSet = new Set(LEGAL_EDGES.map(([f, t]) => `${f}->${t}`));
    const illegalPairs: ReadonlyArray<readonly [State, State]> = ALL_STATES.flatMap(
      (f) => ALL_STATES.map((t) => [f, t] as const),
    ).filter(([f, t]) => !legalSet.has(`${f}->${t}`));

    // Provide context that would have satisfied all guards if the edge were legal,
    // so any false result is purely from the table lookup (and not guard
    // accidents).
    const validCtx = ctx({
      now: new Date("2030-01-01T00:00:00.000Z"),
      assets: [asset("a1", "BOUND")],
      bindings: [binding("b1", "ACCEPTED")],
    });

    it.each(illegalPairs)(
      "illegal: %s → %s returns false",
      (from, to) => {
        expect(canTransition(from, to, validCtx)).toBe(false);
      },
    );

    it("there are exactly 30 illegal pairs", () => {
      expect(illegalPairs.length).toBe(30);
    });

    it("self-loops are all illegal", () => {
      for (const s of ALL_STATES) {
        expect(canTransition(s, s, validCtx)).toBe(false);
      }
    });
  });
});

// Hooks for cross-test type checking. Suppress unused-symbol warnings.
void drop;
