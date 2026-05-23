// Drops module — repository seam.
//
// Per the credit-ledger / shopify-billing pattern, this is the ONLY file
// in app/lib/drops that imports @prisma/client. The other files take a
// `db: PrismaClient` parameter (or the narrow interface below) and stay
// pure-DB-free at the type level.
//
// We don't ship an in-memory fake here because every drops test that
// would benefit from one is integration-style anyway (state lives in
// Postgres and the SM-via-Prisma-transaction atomicity is half the
// contract). If a unit-style consumer ever needs one, add it then.

import type { Drop, DropState, Prisma, PrismaClient } from "@prisma/client";

export type DropsDb = PrismaClient;
export type DropsTx = Prisma.TransactionClient;
// Re-export so non-repository files have one place to pull the Prisma row
// shape from without naming @prisma/client themselves.
export type DropRow = Drop;

export async function findDropById(
  db: DropsDb | DropsTx,
  dropId: string,
): Promise<Drop | null> {
  return db.drop.findUnique({ where: { id: dropId } });
}

// Returns active drops in the same shop whose scopedProductIds overlap
// with the supplied list, excluding the drop being locked itself.
//
// "Active" = any state except ARCHIVED. DRAFT counts as active to prevent
// merchants from spawning two parallel half-finished drops on the same
// product — see productLock.integration.test.ts for the rule.
export async function findActiveDropsByProductGids(
  db: DropsDb | DropsTx,
  shopId: string,
  productGids: readonly string[],
  excludeDropId: string,
): Promise<Array<Pick<Drop, "id" | "name" | "state" | "scopedProductIds">>> {
  if (productGids.length === 0) {
    return [];
  }
  return db.drop.findMany({
    where: {
      shopId,
      id: { not: excludeDropId },
      state: { not: "ARCHIVED" },
      scopedProductIds: { hasSome: [...productGids] },
    },
    select: {
      id: true,
      name: true,
      state: true,
      scopedProductIds: true,
    },
  });
}

export interface UpdateScopeAndStateInput {
  readonly dropId: string;
  readonly scopedProductIds: readonly string[];
  readonly variantSnapshot: unknown;
  readonly lastEditedByStaffId: string;
  readonly nextState: DropState;
}

export async function updateScopeAndState(
  tx: DropsTx,
  input: UpdateScopeAndStateInput,
): Promise<Drop> {
  return tx.drop.update({
    where: { id: input.dropId },
    data: {
      scopedProductIds: [...input.scopedProductIds],
      variantSnapshot: input.variantSnapshot as Prisma.InputJsonValue,
      lastEditedByStaffId: input.lastEditedByStaffId,
      state: input.nextState,
    },
  });
}
