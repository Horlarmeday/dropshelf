import { describe, expect, it } from "vitest";

import { GoodwillCapExceededError } from "../errors";
import { applyGoodwillGrant } from "../goodwillCap";
import { InMemoryCreditTransactionRepository } from "../repository";

const SHOP_ID = "shop_test";

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

// All boundary tests use UTC dates because quarters are computed in UTC.
// Q2 2026 = April 1 00:00:00.000Z (inclusive) through July 1 00:00:00.000Z
// (exclusive).
const Q2_APR_15 = new Date("2026-04-15T12:00:00Z");
const Q2_JUN_30 = new Date("2026-06-30T23:59:59Z");
const Q2_START = new Date("2026-04-01T00:00:00.000Z");
const Q3_START = new Date("2026-07-01T00:00:00.000Z");

describe("applyGoodwillGrant — 25-credit-per-quarter cap", () => {
  it("first goodwill grant of +10 is allowed and written with OVERAGE_GRANT reason", async () => {
    const repo = fresh();
    const row = await applyGoodwillGrant(
      repo,
      SHOP_ID,
      10,
      "AI provider 5xx",
      Q2_APR_15,
    );
    expect(row.delta).toBe(10);
    expect(row.reason).toBe("OVERAGE_GRANT");
    expect(row.metadata).toMatchObject({ goodwill: true });
  });

  it("cumulative +10, +10, +5 in the same quarter is allowed (total 25)", async () => {
    const repo = fresh();
    await applyGoodwillGrant(repo, SHOP_ID, 10, "r1", Q2_APR_15);
    await applyGoodwillGrant(repo, SHOP_ID, 10, "r2", Q2_APR_15);
    const third = await applyGoodwillGrant(repo, SHOP_ID, 5, "r3", Q2_APR_15);
    expect(third.delta).toBe(5);
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(25);
  });

  it("cumulative +10, +10, +6 in the same quarter rejects the third (26th credit)", async () => {
    const repo = fresh();
    await applyGoodwillGrant(repo, SHOP_ID, 10, "r1", Q2_APR_15);
    await applyGoodwillGrant(repo, SHOP_ID, 10, "r2", Q2_APR_15);
    await expect(
      applyGoodwillGrant(repo, SHOP_ID, 6, "r3", Q2_JUN_30),
    ).rejects.toBeInstanceOf(GoodwillCapExceededError);
    // No partial write.
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(20);
  });

  it("single-row +26 attempt rejects with GoodwillCapExceededError", async () => {
    const repo = fresh();
    await expect(
      applyGoodwillGrant(repo, SHOP_ID, 26, "support refund", Q2_APR_15),
    ).rejects.toBeInstanceOf(GoodwillCapExceededError);
  });

  it("new quarter resets the cap: Q2 maxed, Q3 allows another 25", async () => {
    const repo = fresh();
    await applyGoodwillGrant(repo, SHOP_ID, 25, "q2 batch", Q2_APR_15);
    const q3 = await applyGoodwillGrant(repo, SHOP_ID, 25, "q3 batch", Q3_START);
    expect(q3.delta).toBe(25);
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(50);
  });

  it("quarter boundary: a txn at exactly 2026-04-01T00:00:00.000Z belongs to Q2", async () => {
    const repo = fresh();
    await applyGoodwillGrant(repo, SHOP_ID, 25, "q2 inclusive lower", Q2_START);
    // Another grant at Q2 close should reject — boundary belongs to Q2.
    await expect(
      applyGoodwillGrant(repo, SHOP_ID, 1, "q2 close", Q2_JUN_30),
    ).rejects.toBeInstanceOf(GoodwillCapExceededError);
  });

  it("zero or negative delta rejects", async () => {
    const repo = fresh();
    await expect(
      applyGoodwillGrant(repo, SHOP_ID, 0, "noop", Q2_APR_15),
    ).rejects.toThrow();
    await expect(
      applyGoodwillGrant(repo, SHOP_ID, -1, "negative", Q2_APR_15),
    ).rejects.toThrow();
  });
});
