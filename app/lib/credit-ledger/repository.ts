// Credit Ledger — repository seam.
//
// The pure ledger module talks to persistence only through this interface.
// Two implementations:
//   - InMemoryCreditTransactionRepository — used by unit tests (Strategy A).
//   - PrismaCreditTransactionRepository — production + integration tests
//     (Strategy B), backed by a Prisma client extended to reject UPDATE/
//     DELETE on CreditTransaction (application-layer append-only guard).
//
// Important: this is the ONLY file in the credit-ledger module allowed to
// import @prisma/client. The pure modules (applyTransaction.ts, etc.) take
// the repository as a parameter and remain DB-free.

import type { Prisma, PrismaClient } from "@prisma/client";

import type { CreditReason } from "./types";

export interface NewCreditTransaction {
  readonly shopId: string;
  readonly delta: number;
  readonly reason: CreditReason;
  readonly dropId?: string;
  readonly assetId?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface CreditTransactionRow {
  readonly id: string;
  readonly shopId: string;
  readonly delta: number;
  readonly reason: CreditReason;
  readonly dropId: string | null;
  readonly assetId: string | null;
  readonly metadata: Record<string, unknown> | null;
  readonly createdAt: Date;
}

export interface CreditTransactionRepository {
  insertTransaction(input: NewCreditTransaction): Promise<CreditTransactionRow>;
  listForShop(shopId: string): Promise<readonly CreditTransactionRow[]>;
  readBalanceCache(shopId: string): Promise<number>;
  writeBalanceCache(shopId: string, balance: number): Promise<void>;
  lockShopForUpdate(shopId: string): Promise<void>;
  transaction<T>(
    fn: (txRepo: CreditTransactionRepository) => Promise<T>,
  ): Promise<T>;
}

// ============================================================
// In-memory fake — used by the pure unit tests.
// ============================================================

let inMemoryIdCounter = 0;
function nextInMemoryId(): string {
  inMemoryIdCounter += 1;
  return `mem_${inMemoryIdCounter.toString(36)}`;
}

export class InMemoryCreditTransactionRepository
  implements CreditTransactionRepository
{
  private rows: CreditTransactionRow[] = [];
  private balanceCache: Map<string, number> = new Map();

  seedShop(shopId: string, initialBalance = 0): void {
    if (!this.balanceCache.has(shopId)) {
      this.balanceCache.set(shopId, initialBalance);
    }
  }

  async insertTransaction(
    input: NewCreditTransaction,
  ): Promise<CreditTransactionRow> {
    const row: CreditTransactionRow = {
      id: nextInMemoryId(),
      shopId: input.shopId,
      delta: input.delta,
      reason: input.reason,
      dropId: input.dropId ?? null,
      assetId: input.assetId ?? null,
      metadata: input.metadata ?? null,
      createdAt: new Date(),
    };
    this.rows.push(row);
    return row;
  }

  async listForShop(
    shopId: string,
  ): Promise<readonly CreditTransactionRow[]> {
    return this.rows
      .filter((r) => r.shopId === shopId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async readBalanceCache(shopId: string): Promise<number> {
    return this.balanceCache.get(shopId) ?? 0;
  }

  async writeBalanceCache(shopId: string, balance: number): Promise<void> {
    this.balanceCache.set(shopId, balance);
  }

  async lockShopForUpdate(_shopId: string): Promise<void> {
    // No-op in memory; single-threaded JS execution serializes calls.
  }

  async transaction<T>(
    fn: (txRepo: CreditTransactionRepository) => Promise<T>,
  ): Promise<T> {
    // Snapshot for rollback on throw — the fake repo offers true atomicity
    // so tests for transactional behavior work without Postgres.
    const rowsSnapshot = [...this.rows];
    const cacheSnapshot = new Map(this.balanceCache);
    try {
      return await fn(this);
    } catch (err) {
      this.rows = rowsSnapshot;
      this.balanceCache = cacheSnapshot;
      throw err;
    }
  }
}

// ============================================================
// Prisma-backed implementation.
// ============================================================

type ExtendedPrismaClient = ReturnType<typeof extendPrismaForAppendOnly>;

// The extension blocks every mutation on CreditTransaction except `create`.
// Append-only is documented in prisma/schema.prisma lines 14-19 as an
// application-layer guard; this is its implementation.
function extendPrismaForAppendOnly(client: PrismaClient) {
  // Prisma `$extends.query` interceptors must call `query(args)` or return a
  // result. Returning early without calling `query` silently no-ops the
  // operation. To enforce append-only we throw before `query` runs.
  const reject =
    (op: string) =>
    async (): Promise<never> => {
      throw new Error(
        `CreditTransaction is append-only — ${op} is not permitted`,
      );
    };
  return client.$extends({
    name: "credit-ledger/append-only",
    query: {
      creditTransaction: {
        update: reject("update"),
        updateMany: reject("updateMany"),
        upsert: reject("upsert"),
        delete: reject("delete"),
        deleteMany: reject("deleteMany"),
      },
    },
  });
}

type PrismaTransactionClient = Prisma.TransactionClient;

export class PrismaCreditTransactionRepository
  implements CreditTransactionRepository
{
  // Public so integration tests can verify the extension rejects mutations.
  readonly client: ExtendedPrismaClient;
  private readonly base: PrismaClient;
  private readonly tx: PrismaTransactionClient | null;

  constructor(client: PrismaClient, tx?: PrismaTransactionClient) {
    this.base = client;
    this.client = extendPrismaForAppendOnly(client);
    this.tx = tx ?? null;
  }

  private db(): PrismaTransactionClient | ExtendedPrismaClient {
    return this.tx ?? this.client;
  }

  async insertTransaction(
    input: NewCreditTransaction,
  ): Promise<CreditTransactionRow> {
    const row = await this.db().creditTransaction.create({
      data: {
        shopId: input.shopId,
        delta: input.delta,
        reason: input.reason,
        dropId: input.dropId,
        assetId: input.assetId,
        metadata:
          input.metadata === undefined
            ? undefined
            : (input.metadata as Prisma.InputJsonValue),
      },
    });
    return toRow(row);
  }

  async listForShop(
    shopId: string,
  ): Promise<readonly CreditTransactionRow[]> {
    const rows = await this.db().creditTransaction.findMany({
      where: { shopId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(toRow);
  }

  async readBalanceCache(shopId: string): Promise<number> {
    const shop = await this.db().shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { creditBalanceCache: true },
    });
    return shop.creditBalanceCache;
  }

  async writeBalanceCache(shopId: string, balance: number): Promise<void> {
    await this.db().shop.update({
      where: { id: shopId },
      data: { creditBalanceCache: balance },
    });
  }

  async lockShopForUpdate(shopId: string): Promise<void> {
    // Postgres row-level lock. Required for serialization of concurrent
    // applyTransaction calls — without it, two concurrent +delta operations
    // can read the same balance and write a torn cache.
    await this.db().$queryRaw`SELECT id FROM "Shop" WHERE id = ${shopId} FOR UPDATE`;
  }

  async transaction<T>(
    fn: (txRepo: CreditTransactionRepository) => Promise<T>,
  ): Promise<T> {
    if (this.tx !== null) {
      // Already inside a transaction — reuse it. Prevents accidental nesting
      // and the surprising savepoint semantics that come with it.
      return fn(this);
    }
    return this.base.$transaction(async (tx) => {
      const txRepo = new PrismaCreditTransactionRepository(
        this.base,
        tx as PrismaTransactionClient,
      );
      return fn(txRepo);
    });
  }
}

function toRow(row: {
  id: string;
  shopId: string;
  delta: number;
  reason: string;
  dropId: string | null;
  assetId: string | null;
  metadata: unknown;
  createdAt: Date;
}): CreditTransactionRow {
  return {
    id: row.id,
    shopId: row.shopId,
    delta: row.delta,
    reason: row.reason as CreditReason,
    dropId: row.dropId,
    assetId: row.assetId,
    metadata:
      row.metadata === null || row.metadata === undefined
        ? null
        : (row.metadata as Record<string, unknown>),
    createdAt: row.createdAt,
  };
}
