import { describe, expect, it } from "vitest";

import { transition } from "../dropMachine";
import { IllegalTransitionError } from "../errors";
import type {
  AssetLike,
  BindingLike,
  DropEvent,
  DropLike,
  DropState,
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

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function asset(
  id: string,
  pipelineStatus: AssetLike["pipelineStatus"] = "BOUND",
): AssetLike {
  return { id, pipelineStatus };
}

function binding(
  id: string,
  reviewState: BindingLike["reviewState"] = "ACCEPTED",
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

describe("transition — Drop machine", () => {
  describe("legal transitions return the new state", () => {
    it("DRAFT → SCOPED on LOCK_SCOPE", () => {
      const d = drop({ state: "DRAFT" });
      const next = transition(d, { kind: "LOCK_SCOPE" }, ctx());
      expect(next).toBe<DropState>("SCOPED");
    });

    it("SCOPED → UPLOADING on MINT_FIRST_PRESIGN", () => {
      const d = drop({ state: "SCOPED" });
      const next = transition(d, { kind: "MINT_FIRST_PRESIGN" }, ctx());
      expect(next).toBe<DropState>("UPLOADING");
    });

    it("UPLOADING → PROCESSING on PROCESS_REQUESTED with ≥1 asset", () => {
      const d = drop({ state: "UPLOADING" });
      const next = transition(
        d,
        { kind: "PROCESS_REQUESTED" },
        ctx({ assets: [asset("a1", "UPLOADED")] }),
      );
      expect(next).toBe<DropState>("PROCESSING");
    });

    it("UPLOADING → PROCESSING on ALL_UPLOADS_DONE with ≥1 asset", () => {
      const d = drop({ state: "UPLOADING" });
      const next = transition(
        d,
        { kind: "ALL_UPLOADS_DONE" },
        ctx({ assets: [asset("a1", "UPLOADED")] }),
      );
      expect(next).toBe<DropState>("PROCESSING");
    });

    it("PROCESSING → UPLOADING on ADD_MORE_PHOTOS", () => {
      const d = drop({ state: "PROCESSING" });
      const next = transition(d, { kind: "ADD_MORE_PHOTOS" }, ctx());
      expect(next).toBe<DropState>("UPLOADING");
    });

    it("PROCESSING → COMPLETED on PIPELINE_DRAINED when all guards pass", () => {
      const d = drop({ state: "PROCESSING" });
      const next = transition(
        d,
        { kind: "PIPELINE_DRAINED" },
        ctx({
          assets: [asset("a1", "BOUND"), asset("a2", "REJECTED")],
          bindings: [binding("b1", "ACCEPTED")],
        }),
      );
      expect(next).toBe<DropState>("COMPLETED");
    });

    it("COMPLETED → ARCHIVED on ARCHIVE at 30 days inactivity", () => {
      const updatedAt = new Date("2026-01-01T00:00:00.000Z");
      const now = new Date(updatedAt.getTime() + THIRTY_DAYS_MS);
      const d = drop({ state: "COMPLETED", updatedAt });
      const next = transition(d, { kind: "ARCHIVE" }, ctx({ now }));
      expect(next).toBe<DropState>("ARCHIVED");
    });

    it("COMPLETED → ARCHIVED on ARCHIVE with merchantInitiated=true bypasses time guard", () => {
      const d = drop({ state: "COMPLETED" });
      const now = new Date("2026-01-01T00:00:00.000Z"); // same as updatedAt
      const next = transition(
        d,
        { kind: "ARCHIVE", merchantInitiated: true },
        ctx({ now }),
      );
      expect(next).toBe<DropState>("ARCHIVED");
    });
  });

  describe("immutability", () => {
    it("does not mutate the input drop (Object.freeze guard)", () => {
      const d = Object.freeze(drop({ state: "DRAFT" })) as DropLike;
      const next = transition(d, { kind: "LOCK_SCOPE" }, ctx());
      expect(next).toBe<DropState>("SCOPED");
      expect(d.state).toBe<DropState>("DRAFT");
    });
  });

  describe("illegal transitions throw IllegalTransitionError", () => {
    it("DRAFT + MINT_FIRST_PRESIGN throws (no edge for that event from DRAFT)", () => {
      const d = drop({ state: "DRAFT" });
      expect(() =>
        transition(d, { kind: "MINT_FIRST_PRESIGN" }, ctx()),
      ).toThrowError(IllegalTransitionError);
    });

    it("error fields are populated: from, to, reason", () => {
      const d = drop({ state: "ARCHIVED" });
      try {
        transition(d, { kind: "LOCK_SCOPE" }, ctx());
        expect.unreachable("transition should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(IllegalTransitionError);
        expect(err).toBeInstanceOf(Error);
        const e = err as IllegalTransitionError;
        expect(e.from).toBe<DropState>("ARCHIVED");
        expect(e.name).toBe("IllegalTransitionError");
        expect(typeof e.reason).toBe("string");
        expect(e.reason.length).toBeGreaterThan(0);
      }
    });

    it("guard-failure reason names *why*: 'pending reviews remain'", () => {
      const d = drop({ state: "PROCESSING" });
      try {
        transition(
          d,
          { kind: "PIPELINE_DRAINED" },
          ctx({
            assets: [asset("a1", "BOUND")],
            bindings: [binding("b1", "PENDING_REVIEW")],
          }),
        );
        expect.unreachable("transition should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(IllegalTransitionError);
        const e = err as IllegalTransitionError;
        expect(e.from).toBe<DropState>("PROCESSING");
        expect(e.to).toBe<DropState>("COMPLETED");
        expect(e.reason.toLowerCase()).toMatch(/pending|review/);
      }
    });

    it("guard-failure reason for archive-too-soon mentions the 30-day window", () => {
      const d = drop({
        state: "COMPLETED",
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      });
      const now = new Date("2026-01-15T00:00:00.000Z");
      try {
        transition(d, { kind: "ARCHIVE" }, ctx({ now }));
        expect.unreachable("transition should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(IllegalTransitionError);
        const e = err as IllegalTransitionError;
        expect(e.from).toBe<DropState>("COMPLETED");
        expect(e.to).toBe<DropState>("ARCHIVED");
        expect(e.reason.toLowerCase()).toMatch(/30|day|old/);
      }
    });

    it("ARCHIVED is terminal: every event throws", () => {
      const events: DropEvent[] = [
        { kind: "LOCK_SCOPE" },
        { kind: "MINT_FIRST_PRESIGN" },
        { kind: "PROCESS_REQUESTED" },
        { kind: "ALL_UPLOADS_DONE" },
        { kind: "ADD_MORE_PHOTOS" },
        { kind: "PIPELINE_DRAINED" },
        { kind: "ARCHIVE" },
        { kind: "ARCHIVE", merchantInitiated: true },
      ];
      const d = drop({ state: "ARCHIVED" });
      for (const e of events) {
        expect(() => transition(d, e, ctx())).toThrowError(
          IllegalTransitionError,
        );
      }
    });

    it("COMPLETED cannot go back to UPLOADING (no event maps the edge)", () => {
      const d = drop({ state: "COMPLETED" });
      expect(() =>
        transition(d, { kind: "ADD_MORE_PHOTOS" }, ctx()),
      ).toThrowError(IllegalTransitionError);
    });

    it("UPLOADING → PROCESSING with zero assets throws with descriptive reason", () => {
      const d = drop({ state: "UPLOADING" });
      try {
        transition(d, { kind: "PROCESS_REQUESTED" }, ctx({ assets: [] }));
        expect.unreachable("transition should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(IllegalTransitionError);
        const e = err as IllegalTransitionError;
        expect(e.reason.toLowerCase()).toMatch(/asset|photo|empty/);
      }
    });
  });

  describe("all six legal edges, smoke", () => {
    it.each([
      ["DRAFT", "SCOPED"],
      ["SCOPED", "UPLOADING"],
      ["UPLOADING", "PROCESSING"],
      ["PROCESSING", "UPLOADING"],
      ["PROCESSING", "COMPLETED"],
      ["COMPLETED", "ARCHIVED"],
    ] as const)("legal edge %s → %s exists and produces target", (from, to) => {
      void ALL_STATES;
      // Pick an event and ctx per edge.
      let event: DropEvent;
      let context: DropTransitionContext;
      switch (`${from}->${to}`) {
        case "DRAFT->SCOPED":
          event = { kind: "LOCK_SCOPE" };
          context = ctx();
          break;
        case "SCOPED->UPLOADING":
          event = { kind: "MINT_FIRST_PRESIGN" };
          context = ctx();
          break;
        case "UPLOADING->PROCESSING":
          event = { kind: "PROCESS_REQUESTED" };
          context = ctx({ assets: [asset("a1", "UPLOADED")] });
          break;
        case "PROCESSING->UPLOADING":
          event = { kind: "ADD_MORE_PHOTOS" };
          context = ctx();
          break;
        case "PROCESSING->COMPLETED":
          event = { kind: "PIPELINE_DRAINED" };
          context = ctx({
            assets: [asset("a1", "BOUND")],
            bindings: [binding("b1", "ACCEPTED")],
          });
          break;
        case "COMPLETED->ARCHIVED": {
          event = { kind: "ARCHIVE", merchantInitiated: true };
          context = ctx();
          break;
        }
        default:
          throw new Error(`unhandled edge ${from}->${to}`);
      }
      const d = drop({ state: from });
      expect(transition(d, event, context)).toBe(to);
    });
  });
});
