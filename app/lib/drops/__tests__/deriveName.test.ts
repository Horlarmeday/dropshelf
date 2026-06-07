// Unit tests for deriveName — the pure drop-name builder. No DB, no i18n.
//
// Connectors here mirror the English bundle shape the scope action will pass
// (drops.name.join / drops.name.andMore), so these tests double as the contract
// the action must satisfy when it resolves real i18n strings.

import { describe, expect, it } from "vitest";

import { deriveName, MAX_TITLE_LENGTH, type DeriveNameRow } from "../deriveName";

const connectors = {
  join: " + ",
  andMore: (first: string, count: number) => `${first} + ${count} more`,
};

function row(productId: string, productTitle: string): DeriveNameRow {
  return { productId, productTitle };
}

describe("deriveName", () => {
  it("one product → bare title", () => {
    expect(deriveName([row("p1", "Hat")], connectors)).toBe("Hat");
  });

  it("two products → 'A + B'", () => {
    expect(deriveName([row("p1", "Hat"), row("p2", "Mug")], connectors)).toBe(
      "Hat + Mug",
    );
  });

  it("three products → 'first + 2 more'", () => {
    expect(
      deriveName([row("p1", "Hat"), row("p2", "Mug"), row("p3", "Tee")], connectors),
    ).toBe("Hat + 2 more");
  });

  it("five products → 'first + 4 more'", () => {
    const rows = ["Hat", "Mug", "Tee", "Cap", "Bag"].map((t, i) =>
      row(`p${i}`, t),
    );
    expect(deriveName(rows, connectors)).toBe("Hat + 4 more");
  });

  it("dedupes multiple variants of the same product to one entry", () => {
    // 4 variants of p1, 4 of p2 → counts as 2 products, not 8.
    const rows = [
      row("p1", "Hat"),
      row("p1", "Hat"),
      row("p1", "Hat"),
      row("p2", "Mug"),
      row("p2", "Mug"),
    ];
    expect(deriveName(rows, connectors)).toBe("Hat + Mug");
  });

  it("preserves first-seen (snapshot) order, not alphabetical", () => {
    const rows = [row("p3", "Tee"), row("p1", "Hat"), row("p2", "Mug")];
    expect(deriveName(rows, connectors)).toBe("Tee + 2 more");
  });

  it("truncates a single long title to the cap with an ellipsis", () => {
    const long = "Limited Edition Hand-Dyed Merino Wool Crewneck Sweater For Winter Collection";
    const result = deriveName([row("p1", long)], connectors);
    expect(result.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
    expect(result.endsWith("…")).toBe(true);
    expect(result.startsWith("Limited Edition Hand-Dyed")).toBe(true);
  });

  it("does not truncate a title exactly at the cap length", () => {
    const exact = "a".repeat(MAX_TITLE_LENGTH);
    expect(deriveName([row("p1", exact)], connectors)).toBe(exact);
  });

  it("empty snapshot → empty string", () => {
    expect(deriveName([], connectors)).toBe("");
  });

  it("malformed rows (missing/blank title, non-string id) are skipped", () => {
    const rows = [
      { productId: "p1", productTitle: "   " } as DeriveNameRow, // blank title
      { productId: 123 as unknown as string, productTitle: "Bad" }, // bad id
      row("p2", "Mug"),
    ];
    expect(deriveName(rows, connectors)).toBe("Mug");
  });

  it("all rows malformed → empty string (never throws)", () => {
    const rows = [
      null as unknown as DeriveNameRow,
      { productId: "p1", productTitle: "" } as DeriveNameRow,
    ];
    expect(deriveName(rows, connectors)).toBe("");
  });

  it("non-array input → empty string", () => {
    expect(deriveName(undefined as unknown as DeriveNameRow[], connectors)).toBe("");
  });
});
