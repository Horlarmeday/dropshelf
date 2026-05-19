import { describe, it, expect } from "vitest";

import {
  makeShop,
  makeDrop,
  makeAsset,
  makeBinding,
  makeColorReference,
} from "./factories";

// Smoke test: confirms the harness wires up and factories are loud about
// being unimplemented (so a downstream test using one fails clearly rather
// than silently passing with `undefined`). Issue #6 will replace this file
// with real factory contract tests.

describe("test factories (issue #2 placeholder)", () => {
  it.each([
    ["makeShop", makeShop],
    ["makeDrop", makeDrop],
    ["makeAsset", makeAsset],
    ["makeBinding", makeBinding],
    ["makeColorReference", makeColorReference],
  ])("%s throws 'not implemented'", (name, factory) => {
    expect(() => factory()).toThrow(/not implemented/);
    expect(() => factory()).toThrow(new RegExp(name));
  });
});
