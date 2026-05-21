import { describe, expect, it } from "vitest";

import { applyTransaction } from "../applyTransaction";
import { computeBalance } from "../computeBalance";
import { InMemoryCreditTransactionRepository } from "../repository";

const SHOP_ID = "shop_test";

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

describe("balanceCache invariant", () => {
  it("cache equals SUM(delta) after every applyTransaction", async () => {
    const repo = fresh();
    const deltas = [10, -3, -2, 500, -100, -50, 1500, -200];
    let running = 0;
    for (const d of deltas) {
      const reason = d >= 0 ? "PLAN_GRANT" : "BG_REMOVAL_DEBIT";
      await applyTransaction(repo, { shopId: SHOP_ID, delta: d, reason });
      running += d;
      expect(await repo.readBalanceCache(SHOP_ID)).toBe(running);
      expect(await computeBalance(repo, SHOP_ID)).toBe(running);
    }
  });

  it("planted desync is corrected by the next applyTransaction (cache is not blindly trusted)", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 100,
      reason: "PLAN_GRANT",
    });
    // Plant a stale/wrong cache value.
    await repo.writeBalanceCache(SHOP_ID, 9999);
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -10,
      reason: "BG_REMOVAL_DEBIT",
    });
    // Recomputed from ledger truth, not from the stale cache.
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(90);
    expect(await computeBalance(repo, SHOP_ID)).toBe(90);
  });

  it("ten random applyTransaction calls keep cache = SUM(delta)", async () => {
    const repo = fresh();
    // Deterministic pseudo-random sequence.
    const seq = [+50, -7, +12, -3, +200, -100, +1, -1, +500, -250];
    let running = 0;
    for (const d of seq) {
      const reason = d >= 0 ? "PLAN_GRANT" : "BG_REMOVAL_DEBIT";
      await applyTransaction(repo, { shopId: SHOP_ID, delta: d, reason });
      running += d;
    }
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(running);
    expect(await computeBalance(repo, SHOP_ID)).toBe(running);
  });
});
