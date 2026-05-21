// Credit Ledger — upgradeGrant.
//
// Grants the DIFFERENCE between the new tier's monthly allotment and the
// previous tier's — never the full new allotment. Starter (500) → Growth
// (2000) writes +1500. Downgrades are not handled here (they're queued for
// the next billing cycle by #10); attempting one throws.

import { applyTransaction } from "./applyTransaction";
import { getPlan } from "../pricing/plans";
import { IllegalDowngradeError } from "./errors";
import type {
  CreditTransactionRepository,
  CreditTransactionRow,
} from "./repository";
import type { PlanTier } from "../pricing/types";

export async function upgradeGrant(
  repo: CreditTransactionRepository,
  shopId: string,
  fromTier: PlanTier,
  toTier: PlanTier,
): Promise<CreditTransactionRow | null> {
  const from = getPlan(fromTier);
  const to = getPlan(toTier);
  const delta = to.monthlyCreditAllotment - from.monthlyCreditAllotment;

  if (delta === 0) return null;
  if (delta < 0) throw new IllegalDowngradeError(fromTier, toTier);

  return applyTransaction(repo, {
    shopId,
    delta,
    reason: "PLAN_GRANT",
    metadata: { upgradeFrom: fromTier, upgradeTo: toTier },
  });
}
