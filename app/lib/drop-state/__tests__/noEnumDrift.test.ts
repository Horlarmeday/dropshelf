import { describe, expect, it } from "vitest";
import {
  AssetPipelineStatus as PrismaAssetPipelineStatus,
  BindingReviewState as PrismaBindingReviewState,
  DropState as PrismaDropState,
} from "@prisma/client";

import {
  ASSET_PIPELINE_STATES,
  BINDING_REVIEW_STATES,
  DROP_STATES,
} from "../types";

// Guard test: if Prisma's generated enums drift (e.g., someone adds a 7th
// DropState value such as REVIEW), this test fails. The Drop machine and
// derived helpers must remain coherent with the database schema.

describe("noEnumDrift — Prisma enums vs module tables", () => {
  it("DropState has exactly six values matching the module table", () => {
    const prismaValues = new Set(Object.values(PrismaDropState));
    const moduleValues = new Set(DROP_STATES);

    expect(prismaValues.size).toBe(6);
    expect(moduleValues.size).toBe(6);

    for (const v of prismaValues) {
      expect(moduleValues.has(v as (typeof DROP_STATES)[number])).toBe(true);
    }
    for (const v of moduleValues) {
      expect(prismaValues.has(v)).toBe(true);
    }
  });

  it("AssetPipelineStatus has exactly ten values matching the module table", () => {
    const prismaValues = new Set(Object.values(PrismaAssetPipelineStatus));
    const moduleValues = new Set(ASSET_PIPELINE_STATES);

    expect(prismaValues.size).toBe(10);
    expect(moduleValues.size).toBe(10);

    for (const v of prismaValues) {
      expect(
        moduleValues.has(v as (typeof ASSET_PIPELINE_STATES)[number]),
      ).toBe(true);
    }
    for (const v of moduleValues) {
      expect(prismaValues.has(v)).toBe(true);
    }
  });

  it("BindingReviewState has exactly five values matching the module table", () => {
    const prismaValues = new Set(Object.values(PrismaBindingReviewState));
    const moduleValues = new Set(BINDING_REVIEW_STATES);

    expect(prismaValues.size).toBe(5);
    expect(moduleValues.size).toBe(5);

    for (const v of prismaValues) {
      expect(
        moduleValues.has(v as (typeof BINDING_REVIEW_STATES)[number]),
      ).toBe(true);
    }
    for (const v of moduleValues) {
      expect(prismaValues.has(v)).toBe(true);
    }
  });

  it("DropState has no REVIEW value (Review Needed is derived, not persisted)", () => {
    const prismaValues = Object.values(PrismaDropState) as readonly string[];
    expect(prismaValues).not.toContain("REVIEW");
    expect((DROP_STATES as readonly string[])).not.toContain("REVIEW");
  });
});
