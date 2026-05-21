// Credit Ledger — applyTransaction.
//
// Appends one CreditTransaction row and rewrites Shop.creditBalanceCache in
// the same DB transaction. The cache is always recomputed from the ledger
// truth (SUM(delta) over the shop's rows after the insert) — never blindly
// `cache + delta`-incremented. That choice makes a planted-desync cache
// self-correct on the next write, which is what `balanceCacheInvariant`
// asserts.

import type {
  CreditTransactionRepository,
  CreditTransactionRow,
  NewCreditTransaction,
} from "./repository";

export async function applyTransaction(
  repo: CreditTransactionRepository,
  input: NewCreditTransaction,
): Promise<CreditTransactionRow> {
  return repo.transaction(async (tx) => {
    await tx.lockShopForUpdate(input.shopId);
    const row = await tx.insertTransaction(input);
    const rows = await tx.listForShop(input.shopId);
    const balance = rows.reduce((acc, r) => acc + r.delta, 0);
    await tx.writeBalanceCache(input.shopId, balance);
    return row;
  });
}
