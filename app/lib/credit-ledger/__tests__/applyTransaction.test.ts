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

describe("applyTransaction", () => {
  it("appends exactly one CreditTransaction row", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 10,
      reason: "WELCOME_GRANT",
    });
    expect(await repo.listForShop(SHOP_ID)).toHaveLength(1);
  });

  it("persists delta and reason", async () => {
    const repo = fresh();
    const row = await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -3,
      reason: "BG_REMOVAL_DEBIT",
    });
    expect(row.delta).toBe(-3);
    expect(row.reason).toBe("BG_REMOVAL_DEBIT");
  });

  it("persists optional dropId, assetId, metadata", async () => {
    const repo = fresh();
    const row = await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -1,
      reason: "BG_REMOVAL_DEBIT",
      dropId: "drop_1",
      assetId: "asset_1",
      metadata: { overageRateCents: 15 },
    });
    expect(row.dropId).toBe("drop_1");
    expect(row.assetId).toBe("asset_1");
    expect(row.metadata).toEqual({ overageRateCents: 15 });
  });

  it("sets createdAt and has no updatedAt (append-only)", async () => {
    const repo = fresh();
    const row = await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 10,
      reason: "WELCOME_GRANT",
    });
    expect(row.createdAt).toBeInstanceOf(Date);
    expect("updatedAt" in row).toBe(false);
  });

  it("updates Shop.creditBalanceCache in the same transaction", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 10,
      reason: "WELCOME_GRANT",
    });
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(10);
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -3,
      reason: "BG_REMOVAL_DEBIT",
    });
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(7);
  });

  it("successive applies sum into the cached balance", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 500,
      reason: "PLAN_GRANT",
    });
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -100,
      reason: "BG_REMOVAL_DEBIT",
    });
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: -200,
      reason: "BG_REMOVAL_DEBIT",
    });
    expect(await computeBalance(repo, SHOP_ID)).toBe(200);
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(200);
  });
});
