import { describe, expect, it } from "vitest";

import { applyTransaction } from "../applyTransaction";
import { computeBalance } from "../computeBalance";
import { monthlyReset } from "../monthlyReset";
import { InMemoryCreditTransactionRepository } from "../repository";

const SHOP_ID = "shop_test";
const PERIOD = new Date("2026-06-01T00:00:00Z");

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

describe("monthlyReset", () => {
  it("Starter w/ 250 leftover: EXPIRATION -250 + PLAN_GRANT +500, balance = 500", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 250,
      reason: "PLAN_GRANT",
    });
    const result = await monthlyReset(repo, SHOP_ID, "STARTER", PERIOD);
    expect(result).not.toBeNull();
    expect(result?.expiration.delta).toBe(-250);
    expect(result?.expiration.reason).toBe("EXPIRATION");
    expect(result?.planGrant.delta).toBe(500);
    expect(result?.planGrant.reason).toBe("PLAN_GRANT");
    expect(await computeBalance(repo, SHOP_ID)).toBe(500);
  });

  it("zero leftover: EXPIRATION row with delta: 0 still recorded (audit choice)", async () => {
    const repo = fresh();
    const result = await monthlyReset(repo, SHOP_ID, "STARTER", PERIOD);
    expect(result?.expiration.delta).toBe(0);
    expect(result?.expiration.reason).toBe("EXPIRATION");
    expect(result?.planGrant.delta).toBe(500);
    expect(await computeBalance(repo, SHOP_ID)).toBe(500);
  });

  it("Starter w/ 800 leftover: EXPIRATION -800 + PLAN_GRANT +500, balance = 500", async () => {
    const repo = fresh();
    await applyTransaction(repo, {
      shopId: SHOP_ID,
      delta: 800,
      reason: "PLAN_GRANT",
    });
    const result = await monthlyReset(repo, SHOP_ID, "STARTER", PERIOD);
    expect(result?.expiration.delta).toBe(-800);
    expect(result?.planGrant.delta).toBe(500);
    expect(await computeBalance(repo, SHOP_ID)).toBe(500);
  });

  it("Growth: PLAN_GRANT is +2000", async () => {
    const repo = fresh();
    const result = await monthlyReset(repo, SHOP_ID, "GROWTH", PERIOD);
    expect(result?.planGrant.delta).toBe(2000);
  });

  it("Scale: PLAN_GRANT is +5000", async () => {
    const repo = fresh();
    const result = await monthlyReset(repo, SHOP_ID, "SCALE", PERIOD);
    expect(result?.planGrant.delta).toBe(5000);
  });

  it("idempotent within same billing period: second call returns null, writes no rows", async () => {
    const repo = fresh();
    await monthlyReset(repo, SHOP_ID, "STARTER", PERIOD);
    const second = await monthlyReset(repo, SHOP_ID, "STARTER", PERIOD);
    expect(second).toBeNull();
    expect(await repo.listForShop(SHOP_ID)).toHaveLength(2);
  });

  it("different periods are not deduplicated", async () => {
    const repo = fresh();
    await monthlyReset(repo, SHOP_ID, "STARTER", PERIOD);
    const next = await monthlyReset(
      repo,
      SHOP_ID,
      "STARTER",
      new Date("2026-07-01T00:00:00Z"),
    );
    expect(next).not.toBeNull();
    expect(await repo.listForShop(SHOP_ID)).toHaveLength(4);
  });
});
