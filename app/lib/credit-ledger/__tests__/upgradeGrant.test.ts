import { describe, expect, it } from "vitest";

import { applyTransaction } from "../applyTransaction";
import { computeBalance } from "../computeBalance";
import { IllegalDowngradeError } from "../errors";
import { InMemoryCreditTransactionRepository } from "../repository";
import { upgradeGrant } from "../upgradeGrant";

const SHOP_ID = "shop_test";

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

describe("upgradeGrant", () => {
  it("Starter → Growth writes +1500 PLAN_GRANT (the *difference*, not 2000)", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 500,
      reason: "PLAN_GRANT",
    });
    const row = await upgradeGrant(repo, SHOP_ID, "STARTER", "GROWTH");
    expect(row).not.toBeNull();
    expect(row?.delta).toBe(1500);
    expect(row?.reason).toBe("PLAN_GRANT");
    expect(await computeBalance(repo, SHOP_ID)).toBe(2000);
  });

  it("Growth → Scale writes +3000", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 2000,
      reason: "PLAN_GRANT",
    });
    const row = await upgradeGrant(repo, SHOP_ID, "GROWTH", "SCALE");
    expect(row?.delta).toBe(3000);
    expect(await computeBalance(repo, SHOP_ID)).toBe(5000);
  });

  it("Starter → Scale writes +4500", async () => {
    const repo = fresh();
    const row = await upgradeGrant(repo, SHOP_ID, "STARTER", "SCALE");
    expect(row?.delta).toBe(4500);
  });

  it("downgrade attempt (Growth → Starter) throws IllegalDowngradeError", async () => {
    const repo = fresh();
    await expect(
      upgradeGrant(repo, SHOP_ID, "GROWTH", "STARTER"),
    ).rejects.toBeInstanceOf(IllegalDowngradeError);
  });

  it("downgrade Scale → Growth throws IllegalDowngradeError", async () => {
    const repo = fresh();
    await expect(
      upgradeGrant(repo, SHOP_ID, "SCALE", "GROWTH"),
    ).rejects.toBeInstanceOf(IllegalDowngradeError);
  });

  it("same-tier is a no-op: returns null, writes no row", async () => {
    const repo = fresh();
    const row = await upgradeGrant(repo, SHOP_ID, "STARTER", "STARTER");
    expect(row).toBeNull();
    expect(await repo.listForShop(SHOP_ID)).toHaveLength(0);
  });
});
