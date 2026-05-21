// Credit Ledger — welcomeGrant.
//
// Issues +10 credits exactly once per shop. Shopify retries the post-
// approval callback; the second call must be a no-op (returns null, writes
// no row). Idempotency is keyed on the existence of a prior WELCOME_GRANT
// row for the shop — there's exactly one welcome grant per subscription
// lifetime by definition.

import { applyTransaction } from "./applyTransaction";
import { WELCOME_CREDIT_COUNT } from "../pricing/plans";
import type {
  CreditTransactionRepository,
  CreditTransactionRow,
} from "./repository";

export async function welcomeGrant(
  repo: CreditTransactionRepository,
  shopId: string,
): Promise<CreditTransactionRow | null> {
  return repo.transaction(async (tx) => {
    const rows = await tx.listForShop(shopId);
    if (rows.some((r) => r.reason === "WELCOME_GRANT")) {
      return null;
    }
    return applyTransaction(tx, {
      shopId,
      delta: WELCOME_CREDIT_COUNT,
      reason: "WELCOME_GRANT",
    });
  });
}
