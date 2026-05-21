import { describe, expect, it } from "vitest";

import { derivedNeedsReview } from "../derived";
import type { BindingLike, DropLike, DropState } from "../types";

const ALL_STATES: ReadonlyArray<DropState> = [
  "DRAFT",
  "SCOPED",
  "UPLOADING",
  "PROCESSING",
  "COMPLETED",
  "ARCHIVED",
];

function drop(state: DropState): DropLike {
  return {
    id: "drop_1",
    state,
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function binding(
  id: string,
  reviewState: BindingLike["reviewState"],
): BindingLike {
  return { id, reviewState };
}

describe("derivedNeedsReview", () => {
  it("PROCESSING + one PENDING_REVIEW binding → true", () => {
    expect(
      derivedNeedsReview(drop("PROCESSING"), [binding("b1", "PENDING_REVIEW")]),
    ).toBe(true);
  });

  it("PROCESSING + zero PENDING_REVIEW bindings → false", () => {
    expect(
      derivedNeedsReview(drop("PROCESSING"), [
        binding("b1", "AUTO_BOUND"),
        binding("b2", "ACCEPTED"),
      ]),
    ).toBe(false);
  });

  it("PROCESSING + mixed PENDING_REVIEW and ACCEPTED → true (any-of)", () => {
    expect(
      derivedNeedsReview(drop("PROCESSING"), [
        binding("b1", "ACCEPTED"),
        binding("b2", "PENDING_REVIEW"),
        binding("b3", "AUTO_BOUND"),
      ]),
    ).toBe(true);
  });

  it("PROCESSING + empty bindings → false", () => {
    expect(derivedNeedsReview(drop("PROCESSING"), [])).toBe(false);
  });

  it.each(["DRAFT", "SCOPED", "UPLOADING", "COMPLETED", "ARCHIVED"] as const)(
    "non-PROCESSING state %s + PENDING_REVIEW binding → false (gated on PROCESSING)",
    (state) => {
      expect(
        derivedNeedsReview(drop(state), [binding("b1", "PENDING_REVIEW")]),
      ).toBe(false);
    },
  );

  it.each(["DRAFT", "SCOPED", "UPLOADING", "COMPLETED", "ARCHIVED"] as const)(
    "non-PROCESSING state %s + empty bindings → false",
    (state) => {
      expect(derivedNeedsReview(drop(state), [])).toBe(false);
    },
  );

  it("truth table: every state × {has PENDING / no PENDING}", () => {
    const cases: ReadonlyArray<{ state: DropState; hasPending: boolean; expected: boolean }> =
      ALL_STATES.flatMap((state) => [
        { state, hasPending: false, expected: false },
        {
          state,
          hasPending: true,
          expected: state === "PROCESSING",
        },
      ]);
    for (const { state, hasPending, expected } of cases) {
      const bindings: BindingLike[] = hasPending
        ? [binding("b1", "PENDING_REVIEW")]
        : [binding("b1", "ACCEPTED")];
      expect(derivedNeedsReview(drop(state), bindings)).toBe(expected);
    }
  });
});
