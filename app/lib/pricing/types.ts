// Pricing & Plans — shared types.
//
// PlanTier mirrors the Prisma enum of the same name. Keeping a local string
// union lets the pure pricing module avoid importing @prisma/client.

export type PlanTier = "STARTER" | "GROWTH" | "SCALE";

export interface PlanConfig {
  readonly tier: PlanTier;
  readonly monthlyPriceCents: number;
  readonly monthlyCreditAllotment: number;
  readonly overageRateCents: number;
  readonly trialDays: number;
  readonly welcomeCreditCount: number;
}
