// createDraftDrop — inserts a fresh DRAFT row.
//
// DRAFT is the Prisma default for Drop.state, so the State Machine is NOT
// involved here: the SM governs lifecycle edges, not row creation. There
// is no hypothetical pre-DRAFT state to move out of. A red-phase test
// guards this with a static grep that fails if this file imports from
// `../drop-state` — see app/lib/drops/__tests__/create.integration.test.ts.
//
// `now` is threaded in so callers can pin time deterministically, mirroring
// the pattern across the credit-ledger and drop-state modules. We don't
// currently use it in the insert itself (createdAt is DB-side), but we
// keep it on the signature so future audit-log writes (#29) inherit it
// without a breaking change.

import type { DropRow, DropsDb } from "./repository";

export interface CreateDraftDropInput {
  readonly shopId: string;
  readonly staffId: string;
  readonly db: DropsDb;
  readonly now: Date;
}

export async function createDraftDrop(input: CreateDraftDropInput): Promise<DropRow> {
  void input.now;
  return input.db.drop.create({
    data: {
      shopId: input.shopId,
      // state defaults to DRAFT per the Prisma schema — explicit here for
      // documentation and to keep the test's "no SM call" grep accurate.
      createdByStaffId: input.staffId,
      lastEditedByStaffId: input.staffId,
    },
  });
}
