import { describe, expect, it } from "vitest";

import { applyTransaction } from "../applyTransaction";
import { computeBalance } from "../computeBalance";
import { monthlyReset } from "../monthlyReset";
import { InMemoryCreditTransactionRepository } from "../repository";
import { upgradeGrant } from "../upgradeGrant";
import { welcomeGrant } from "../welcomeGrant";

const SHOP_ID = "shop_test";

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

describe("computeBalance", () => {
  it("returns 0 for a shop with no transactions", async () => {
    const repo = fresh();
    expect(await computeBalance(repo, SHOP_ID)).toBe(0);
  });

  it("returns the SUM(delta) over all transactions: +10 -3 -2 = 5", async () => {
    const repo = fresh();
    await welcomeGrant(repo, SHOP_ID);
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -3,
      reason: "BG_REMOVAL_DEBIT",
    });
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -2,
      reason: "BG_REMOVAL_DEBIT",
    });
    expect(await computeBalance(repo, SHOP_ID)).toBe(5);
  });

  it("after monthlyReset (Starter, 250 leftover): balance = 500", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 250,
      reason: "PLAN_GRANT",
    });
    await monthlyReset(repo, SHOP_ID, "STARTER", new Date("2026-06-01T00:00:00Z"));
    expect(await computeBalance(repo, SHOP_ID)).toBe(500);
  });

  it("after upgradeGrant Starter (500) → Growth: balance = 2000", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 500,
      reason: "PLAN_GRANT",
    });
    await upgradeGrant(repo, SHOP_ID, "STARTER", "GROWTH");
    expect(await computeBalance(repo, SHOP_ID)).toBe(2000);
  });

  it("is isolated per-shop (other shops do not contribute)", async () => {
    const repo = fresh();
    repo.seedShop("shop_other");
    await welcomeGrant(repo, SHOP_ID);
    await welcomeGrant(repo, "shop_other");
    await applyTransaction(repo, {
      shopId: "shop_other",
      delta: 5000,
      reason: "PLAN_GRANT",
    });
    expect(await computeBalance(repo, SHOP_ID)).toBe(10);
  });
});
