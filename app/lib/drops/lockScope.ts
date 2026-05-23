// lockScope — DRAFT → SCOPED transition.
//
// Headline function of the drop service. Sequence:
//   1. Load the drop (else DropNotFoundError).
//   2. Validate no productGid is already in another active drop for this
//      shop. ARCHIVED frees products; everything else (including DRAFT)
//      counts as active. Conflict → ProductLockConflictError listing every
//      offending drop.
//   3. Fetch the variant snapshot from Shopify Admin GraphQL via the
//      injected ShopifyClient. The fetcher sorts by (productId, position).
//   4. In a single Prisma transaction: write scopedProductIds, snapshot,
//      lastEditedByStaffId, and call the State Machine's `transition` to
//      compute the new state — then commit. If anything inside fails, the
//      drop stays in DRAFT with no partial writes.
//
// The State Machine is imported, not re-implemented — no DropState branching
// lives in this file; every legal edge is resolved by app/lib/drop-state/.

import { IllegalTransitionError, transition } from "../drop-state";
import type { ShopifyClient } from "../shopify/variantSnapshot";

import {
  DropNotEditableError,
  DropNotFoundError,
  ProductLockConflictError,
  type ProductLockConflict,
} from "./errors";
import {
  findActiveDropsByProductGids,
  findDropById,
  updateScopeAndState,
  type DropRow,
  type DropsDb,
} from "./repository";

export interface LockScopeInput {
  readonly dropId: string;
  readonly productGids: readonly string[];
  readonly staffId: string;
  readonly db: DropsDb;
  readonly shopifyClient: ShopifyClient;
  readonly now: Date;
}

export async function lockScope(input: LockScopeInput): Promise<DropRow> {
  const drop = await findDropById(input.db, input.dropId);
  if (drop === null) {
    throw new DropNotFoundError(input.dropId);
  }

  // Conflict check runs BEFORE the snapshot fetch so we never burn a
  // Shopify GraphQL roundtrip on a request that can't possibly succeed.
  const conflictingDrops = await findActiveDropsByProductGids(
    input.db,
    drop.shopId,
    input.productGids,
    drop.id,
  );
  if (conflictingDrops.length > 0) {
    const conflicts: ProductLockConflict[] = [];
    for (const other of conflictingDrops) {
      for (const gid of input.productGids) {
        if (other.scopedProductIds.includes(gid)) {
          conflicts.push({
            productGid: gid,
            dropId: other.id,
            dropName: other.name,
            dropState: other.state,
          });
        }
      }
    }
    throw new ProductLockConflictError(conflicts);
  }

  // Snapshot fetch happens outside the transaction — Shopify is the
  // slow tail. If the SM refuses inside the tx, we discard the snapshot
  // we just fetched; that's the right trade because the SM check is
  // cheap (in-process) and the conflict check above already covers most
  // race-style failures.
  const fetched = await input.shopifyClient.fetchVariantSnapshot(input.productGids);
  // Defensive sort: the contract is that the persisted snapshot is
  // ordered by (productId, position) for reproducibility. The fetcher
  // sorts before returning, but we re-sort here so that any fake or
  // future client substitution can't violate the invariant.
  const snapshot = [...fetched].sort((a, b) => {
    if (a.productId !== b.productId) {
      return a.productId < b.productId ? -1 : 1;
    }
    return a.position - b.position;
  });

  try {
    return await input.db.$transaction(async (tx) => {
      // Re-read inside the tx so we transition against the row's current
      // state, not the read-uncommitted snapshot from step 1. The State
      // Machine refuses any non-DRAFT row here.
      const fresh = await tx.drop.findUniqueOrThrow({ where: { id: drop.id } });
      const nextState = transition(
        { id: fresh.id, state: fresh.state, updatedAt: fresh.updatedAt },
        { kind: "LOCK_SCOPE" },
        {
          now: input.now,
          drop: { id: fresh.id, state: fresh.state, updatedAt: fresh.updatedAt },
          assets: [],
          bindings: [],
        },
      );

      return updateScopeAndState(tx, {
        dropId: fresh.id,
        scopedProductIds: input.productGids,
        variantSnapshot: snapshot,
        lastEditedByStaffId: input.staffId,
        nextState,
      });
    });
  } catch (err) {
    if (err instanceof IllegalTransitionError) {
      throw new DropNotEditableError(drop.state, err);
    }
    throw err;
  }
}
