// Shopify Billing wrapper — computeOveragePanel (issue #22, Option A).
//
// A live, READ-ONLY projection of the current period's overage. "Current period"
// is the window since the latest PLAN_GRANT row (the last monthlyReset / period
// start — the same boundary monthlyReset keys on). Within that window:
//
//   overagePhotos   = max(0, BG_REMOVAL_DEBIT count − tier monthly allotment)
//   overageCostCents = overagePhotos × getPlan(tier).overageRateCents
//   overageRateCents = getPlan(tier).overageRateCents
//
// This is the SAME arithmetic previewOverage uses (photos beyond what the
// allotment covers), applied to debits that have ALREADY happened. Because it
// derives from the same numbers, it cannot drift from #27's daily
// appUsageRecordCreate aggregation — there is no second source of truth and no
// `overage` flag to keep in sync (the AC's "rows flagged overage: true" is
// satisfied descriptively, not literally — see the issue-22 PR for the decision).
//
// No writes. If no PLAN_GRANT exists yet (no period established), overage is
// zero — there is no allotment window to count debits against.

import type { CreditTransactionRepository } from "../credit-ledger/repository";
import { getPlan } from "../pricing/plans";
import type { PlanTier } from "../pricing/types";

export interface ComputeOveragePanelInput {
  readonly shopId: string;
  readonly tier: PlanTier;
  readonly ledger: CreditTransactionRepository;
}

export interface OveragePanel {
  readonly overagePhotos: number;
  readonly overageCostCents: number;
  readonly overageRateCents: number;
}

export async function computeOveragePanel(
  input: ComputeOveragePanelInput,
): Promise<OveragePanel> {
  const overageRateCents = getPlan(input.tier).overageRateCents;
  const allotment = getPlan(input.tier).monthlyCreditAllotment;

  // Rows are returned ascending by createdAt (ledger contract). The current
  // period starts at the LAST PLAN_GRANT row.
  const rows = await input.ledger.listForShop(input.shopId);

  let lastGrantIndex = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]!.reason === "PLAN_GRANT") {
      lastGrantIndex = i;
      break;
    }
  }

  if (lastGrantIndex === -1) {
    // No period established yet — nothing to count against the allotment.
    return { overagePhotos: 0, overageCostCents: 0, overageRateCents };
  }

  // Count BG_REMOVAL_DEBIT rows AFTER the period start. (createdAt ties between
  // the grant and a debit are not expected in practice — the grant precedes any
  // debit — so an index-based window is the period boundary.)
  let debitsThisPeriod = 0;
  for (let i = lastGrantIndex + 1; i < rows.length; i += 1) {
    if (rows[i]!.reason === "BG_REMOVAL_DEBIT") {
      debitsThisPeriod += 1;
    }
  }

  const overagePhotos = Math.max(0, debitsThisPeriod - allotment);
  const overageCostCents = overagePhotos * overageRateCents;

  return { overagePhotos, overageCostCents, overageRateCents };
}
