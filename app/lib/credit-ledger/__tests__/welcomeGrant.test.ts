import { describe, expect, it } from "vitest";

import { computeBalance } from "../computeBalance";
import { InMemoryCreditTransactionRepository } from "../repository";
import { welcomeGrant } from "../welcomeGrant";

const SHOP_ID = "shop_test";

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

describe("welcomeGrant", () => {
  it("writes one CreditTransaction with delta +10 and reason WELCOME_GRANT", async () => {
    const repo = fresh();
    const row = await welcomeGrant(repo, SHOP_ID);
    expect(row).not.toBeNull();
    expect(row?.delta).toBe(10);
    expect(row?.reason).toBe("WELCOME_GRANT");
  });

  it("balance after first call equals 10", async () => {
    const repo = fresh();
    await welcomeGrant(repo, SHOP_ID);
    expect(await computeBalance(repo, SHOP_ID)).toBe(10);
    expect(await repo.readBalanceCache(SHOP_ID)).toBe(10);
  });

  it("is idempotent: second call returns null, writes no row, balance stays 10", async () => {
    const repo = fresh();
    await welcomeGrant(repo, SHOP_ID);
    const second = await welcomeGrant(repo, SHOP_ID);
    expect(second).toBeNull();
    const rows = await repo.listForShop(SHOP_ID);
    expect(rows).toHaveLength(1);
    expect(await computeBalance(repo, SHOP_ID)).toBe(10);
  });

  it("two different shops each get their own WELCOME_GRANT row independently", async () => {
    const repo = fresh();
    repo.seedShop("shop_other");
    const a = await welcomeGrant(repo, SHOP_ID);
    const b = await welcomeGrant(repo, "shop_other");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(await computeBalance(repo, SHOP_ID)).toBe(10);
    expect(await computeBalance(repo, "shop_other")).toBe(10);
  });

  it("transaction has createdAt; no updatedAt field exists (append-only)", async () => {
    const repo = fresh();
    const row = await welcomeGrant(repo, SHOP_ID);
    expect(row?.createdAt).toBeInstanceOf(Date);
    expect(row && "updatedAt" in row).toBe(false);
  });
});
