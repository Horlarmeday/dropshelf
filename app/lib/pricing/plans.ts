// Pricing & Plans registry — single source of truth for tier definitions.
//
// Numbers from DropShelf_AI_Executive_Summary.md §6 and ADR 0007. Money is
// integer cents throughout; credit counts and trial days are integers. Any
// change here is a money change — every constant is locked by a test in
// `plans.test.ts`.

import type { PlanConfig, PlanTier } from "./types";

export const TRIAL_DAYS = 7;
export const WELCOME_CREDIT_COUNT = 10;

// Recommended tier surfaced on the plan picker. UI-only signal, not pricing
// data — kept here so all tier-level metadata stays in one file.
export const RECOMMENDED_TIER: PlanTier = "GROWTH";

export const PLANS: { readonly [K in PlanTier]: PlanConfig } = {
  STARTER: {
    tier: "STARTER",
    monthlyPriceCents: 4900,
    monthlyCreditAllotment: 500,
    overageRateCents: 15,
    trialDays: TRIAL_DAYS,
    welcomeCreditCount: WELCOME_CREDIT_COUNT,
  },
  GROWTH: {
    tier: "GROWTH",
    monthlyPriceCents: 12900,
    monthlyCreditAllotment: 2000,
    overageRateCents: 9,
    trialDays: TRIAL_DAYS,
    welcomeCreditCount: WELCOME_CREDIT_COUNT,
  },
  SCALE: {
    tier: "SCALE",
    monthlyPriceCents: 24900,
    monthlyCreditAllotment: 5000,
    overageRateCents: 7,
    trialDays: TRIAL_DAYS,
    welcomeCreditCount: WELCOME_CREDIT_COUNT,
  },
} as const;

export function getPlan(tier: PlanTier): PlanConfig {
  return PLANS[tier];
}
