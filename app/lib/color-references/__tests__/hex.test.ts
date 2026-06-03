// Unit tests for hex validation/normalization (issue #19). The JIT modal and
// the persist route both reject malformed hex before writing a ColorReference.

import { describe, expect, it } from "vitest";

import { isValidHex, normalizeHex } from "../hex";

describe("isValidHex", () => {
  it("accepts #RRGGBB (case-insensitive)", () => {
    expect(isValidHex("#9CAF88")).toBe(true);
    expect(isValidHex("#9caf88")).toBe(true);
    expect(isValidHex("#000000")).toBe(true);
    expect(isValidHex("#FFFFFF")).toBe(true);
  });

  it("accepts #RGB shorthand", () => {
    expect(isValidHex("#abc")).toBe(true);
    expect(isValidHex("#ABC")).toBe(true);
  });

  it("rejects malformed input", () => {
    expect(isValidHex("green")).toBe(false);
    expect(isValidHex("#12")).toBe(false);
    expect(isValidHex("#12345")).toBe(false);
    expect(isValidHex("9CAF88")).toBe(false); // no leading #
    expect(isValidHex("#GGGGGG")).toBe(false);
    expect(isValidHex("")).toBe(false);
    expect(isValidHex("#1234567")).toBe(false);
  });
});

describe("normalizeHex", () => {
  it("lowercases #RRGGBB", () => {
    expect(normalizeHex("#9CAF88")).toBe("#9caf88");
  });

  it("expands #RGB → #rrggbb", () => {
    expect(normalizeHex("#abc")).toBe("#aabbcc");
    expect(normalizeHex("#0F8")).toBe("#00ff88");
  });

  it("returns null for invalid input", () => {
    expect(normalizeHex("green")).toBeNull();
    expect(normalizeHex("#12")).toBeNull();
  });
});
