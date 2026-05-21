// Credit Ledger — monthlyReset.
//
// Produces an EXPIRATION row (negative delta zeroing the leftover, or 0 if
// nothing was left over — recorded for auditability) and a PLAN_GRANT row
// (positive delta for the new period's allotment). The pair is written in
// one transaction so a partial reset is impossible.
//
// Idempotency: keyed on { shopId, periodStart } stored in metadata. A second
// call with the same periodStart is a no-op and returns null. periodStart
// is normalized to ISO-8601 in the metadata so two Date objects representing
// the same instant compare equal.

import { applyTransaction } from "./applyTransaction";
import { computeBalance } from "./computeBalance";
import { getPlan } from "../pricing/plans";
import type {
  CreditTransactionRepository,
  CreditTransactionRow,
} from "./repository";
import type { PlanTier } from "../pricing/types";

const PERIOD_KEY = "monthlyResetPeriod";

export interface MonthlyResetResult {
  readonly expiration: CreditTransactionRow;
  readonly planGrant: CreditTransactionRow;
}

export async function monthlyReset(
  repo: CreditTransactionRepository,
  shopId: string,
  tier: PlanTier,
  periodStart: Date,
): Promise<MonthlyResetResult | null> {
  const periodKey = periodStart.toISOString();
  return repo.transaction(async (tx) => {
    const rows = await tx.listForShop(shopId);
    const alreadyReset = rows.some(
      (r) =>
        r.reason === "EXPIRATION" &&
        r.metadata !== null &&
        r.metadata[PERIOD_KEY] === periodKey,
    );
    if (alreadyReset) return null;

    const leftover = await computeBalance(tx, shopId);

    // `leftover === 0` produces `-0` via unary negation; normalize to +0
    // so callers comparing with `toBe(0)` (Object.is) match.
    const expirationDelta = leftover === 0 ? 0 : -leftover;
    const expiration = await applyTransaction(tx, {
      shopId,
      delta: expirationDelta,
      reason: "EXPIRATION",
      metadata: { [PERIOD_KEY]: periodKey, leftover },
    });
    const allotment = getPlan(tier).monthlyCreditAllotment;
    const planGrant = await applyTransaction(tx, {
      shopId,
      delta: allotment,
      reason: "PLAN_GRANT",
      metadata: { [PERIOD_KEY]: periodKey, tier },
    });
    return { expiration, planGrant };
  });
}
