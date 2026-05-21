import { describe, expect, expectTypeOf, it } from "vitest";

import { PLANS, getPlan } from "../plans";
import type { PlanConfig, PlanTier } from "../types";

// Pricing & Plans config — locks every documented constant. A typo in any
// number is a money bug; these assertions are the only thing between a
// fat-fingered cent value and shipping it. Numbers come from:
//   - DropShelf_AI_Executive_Summary.md §6
//   - prisma/schema.prisma (PlanTier comment)
//   - docs/adr/0007-trial-and-onboarding-billing.md (trial + welcome)

describe("Pricing & Plans config", () => {
  describe("STARTER", () => {
    const plan = getPlan("STARTER");

    it("monthlyPriceCents === 4900", () => {
      expect(plan.monthlyPriceCents).toBe(4900);
    });

    it("monthlyCreditAllotment === 500", () => {
      expect(plan.monthlyCreditAllotment).toBe(500);
    });

    it("overageRateCents === 15", () => {
      expect(plan.overageRateCents).toBe(15);
    });

    it("trialDays === 7", () => {
      expect(plan.trialDays).toBe(7);
    });

    it("welcomeCreditCount === 10", () => {
      expect(plan.welcomeCreditCount).toBe(10);
    });
  });

  describe("GROWTH", () => {
    const plan = getPlan("GROWTH");

    it("monthlyPriceCents === 12900", () => {
      expect(plan.monthlyPriceCents).toBe(12900);
    });

    it("monthlyCreditAllotment === 2000", () => {
      expect(plan.monthlyCreditAllotment).toBe(2000);
    });

    it("overageRateCents === 9", () => {
      expect(plan.overageRateCents).toBe(9);
    });

    it("trialDays === 7", () => {
      expect(plan.trialDays).toBe(7);
    });

    it("welcomeCreditCount === 10", () => {
      expect(plan.welcomeCreditCount).toBe(10);
    });
  });

  describe("SCALE", () => {
    const plan = getPlan("SCALE");

    it("monthlyPriceCents === 24900", () => {
      expect(plan.monthlyPriceCents).toBe(24900);
    });

    it("monthlyCreditAllotment === 5000", () => {
      expect(plan.monthlyCreditAllotment).toBe(5000);
    });

    it("overageRateCents === 7", () => {
      expect(plan.overageRateCents).toBe(7);
    });

    it("trialDays === 7", () => {
      expect(plan.trialDays).toBe(7);
    });

    it("welcomeCreditCount === 10", () => {
      expect(plan.welcomeCreditCount).toBe(10);
    });
  });

  describe("registry shape", () => {
    it("PLANS has exactly three tiers", () => {
      expect(Object.keys(PLANS).sort()).toEqual(["GROWTH", "SCALE", "STARTER"]);
    });

    it("every plan has integer cents (no floats)", () => {
      for (const tier of Object.keys(PLANS) as PlanTier[]) {
        const plan = getPlan(tier);
        expect(Number.isInteger(plan.monthlyPriceCents)).toBe(true);
        expect(Number.isInteger(plan.monthlyCreditAllotment)).toBe(true);
        expect(Number.isInteger(plan.overageRateCents)).toBe(true);
        expect(Number.isInteger(plan.trialDays)).toBe(true);
        expect(Number.isInteger(plan.welcomeCreditCount)).toBe(true);
      }
    });

    it("PlanTier is exhaustive over the registry (type-level)", () => {
      // If PLANS is missing a tier from the enum, this fails to typecheck.
      expectTypeOf<keyof typeof PLANS>().toEqualTypeOf<PlanTier>();
      expectTypeOf<ReturnType<typeof getPlan>>().toEqualTypeOf<PlanConfig>();
    });
  });
});
