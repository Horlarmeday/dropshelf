// Credit Ledger — computeBalance.
//
// Returns SUM(delta) over all CreditTransaction rows for the shop. Used for
// reconciliation and for the live recompute inside applyTransaction; not the
// hot read path for the UI (the UI reads Shop.creditBalanceCache).

import type { CreditTransactionRepository } from "./repository";

export async function computeBalance(
  repo: CreditTransactionRepository,
  shopId: string,
): Promise<number> {
  const rows = await repo.listForShop(shopId);
  return rows.reduce((acc, r) => acc + r.delta, 0);
}
