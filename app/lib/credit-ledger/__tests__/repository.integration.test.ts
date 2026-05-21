import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applyTransaction } from "../applyTransaction";
import { computeBalance } from "../computeBalance";
import { monthlyReset } from "../monthlyReset";
import { PrismaCreditTransactionRepository } from "../repository";

import { makeShop } from "../../test/factories";

// Strategy B — real Postgres. Exercises DB-level invariants the in-memory
// fake can't prove:
//   - transactional pair (insert row + update cache atomic)
//   - serialization via SELECT ... FOR UPDATE under concurrent applies
//   - every CreditReason enum value persists round-trip
//   - the Prisma client extension blocks UPDATE/DELETE on CreditTransaction
//
// Per app/lib/test/integration-setup.ts, this spec assumes the
// docker-compose.test.yml substrate is running.

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

describe("PrismaCreditTransactionRepository (integration)", () => {
  let prisma: PrismaClient;
  let repo: PrismaCreditTransactionRepository;

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    repo = new PrismaCreditTransactionRepository(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    // TRUNCATE CASCADE — clears every shop-scoped table at once so a stale
    // Drop / Asset / Binding row from a previous test run can't block the
    // Shop deletion via FK.
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
  });

  it("applyTransaction writes both the row and the cache atomically", async () => {
    const shop = await makeShop(prisma);
    await applyTransaction(repo, {
      shopId: shop.id,
      delta: 10,
      reason: "WELCOME_GRANT",
    });
    const reloaded = await prisma.shop.findUniqueOrThrow({
      where: { id: shop.id },
    });
    expect(reloaded.creditBalanceCache).toBe(10);
    const rows = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.delta).toBe(10);
  });

  it("concurrent applyTransaction calls do not tear the balance (serialized via row lock)", async () => {
    const shop = await makeShop(prisma);
    const deltas = [10, -3, 5, -2, 100, -50, 7, -1, 25, -10];
    await Promise.all(
      deltas.map((d) =>
        applyTransaction(repo, {
          shopId: shop.id,
          delta: d,
          reason: d >= 0 ? "PLAN_GRANT" : "BG_REMOVAL_DEBIT",
        }),
      ),
    );
    const expected = deltas.reduce((a, b) => a + b, 0);
    const reloaded = await prisma.shop.findUniqueOrThrow({
      where: { id: shop.id },
    });
    expect(reloaded.creditBalanceCache).toBe(expected);
    expect(await computeBalance(repo, shop.id)).toBe(expected);
  });

  it("persists all six CreditReason enum values round-trip", async () => {
    const shop = await makeShop(prisma);
    const reasons = [
      "WELCOME_GRANT",
      "PLAN_GRANT",
      "OVERAGE_GRANT",
      "BG_REMOVAL_DEBIT",
      "REFUND",
      "EXPIRATION",
    ] as const;
    for (const reason of reasons) {
      await applyTransaction(repo, { shopId: shop.id, delta: 1, reason });
    }
    const rows = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => r.reason)).toEqual(reasons);
  });

  it("monthlyReset writes both rows in one transaction", async () => {
    const shop = await makeShop(prisma);
    await applyTransaction(repo, {
      shopId: shop.id,
      delta: 250,
      reason: "PLAN_GRANT",
    });
    await monthlyReset(
      repo,
      shop.id,
      "STARTER",
      new Date("2026-06-01T00:00:00Z"),
    );
    const rows = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(3);
    expect(rows[1]!.reason).toBe("EXPIRATION");
    expect(rows[1]!.delta).toBe(-250);
    expect(rows[2]!.reason).toBe("PLAN_GRANT");
    expect(rows[2]!.delta).toBe(500);
    const reloaded = await prisma.shop.findUniqueOrThrow({
      where: { id: shop.id },
    });
    expect(reloaded.creditBalanceCache).toBe(500);
  });

  it("Prisma client extension blocks UPDATE on CreditTransaction (append-only guard)", async () => {
    const shop = await makeShop(prisma);
    const row = await applyTransaction(repo, {
      shopId: shop.id,
      delta: 10,
      reason: "WELCOME_GRANT",
    });
    const extended = repo.client;
    await expect(
      extended.creditTransaction.update({
        where: { id: row.id },
        data: { delta: 999 },
      }),
    ).rejects.toThrow();
    // And DELETE is blocked too.
    await expect(
      extended.creditTransaction.delete({ where: { id: row.id } }),
    ).rejects.toThrow();
    // Row is unchanged. We bypass the extension to read by using the bare
    // prisma client.
    const reloaded = await prisma.creditTransaction.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(reloaded.delta).toBe(10);
  });
});
