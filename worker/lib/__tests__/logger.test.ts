import { describe, expect, it } from "vitest";

import { errFields } from "../logger";

describe("errFields", () => {
  it("preserves the existing error.name + error.message shape", () => {
    // Schema must stay backwards-compatible with Axiom queries that key off
    // these fields. The stack-trace addition is additive — see logger.ts.
    const e = new Error("boom");
    e.name = "BoomError";
    const fields = errFields(e);
    expect(fields.error.name).toBe("BoomError");
    expect(fields.error.message).toBe("boom");
  });

  it("includes the stack trace (the dev-readability win)", () => {
    const fields = errFields(new Error("x"));
    expect(typeof fields.error.stack).toBe("string");
    expect(fields.error.stack).toContain("Error: x");
  });
});
