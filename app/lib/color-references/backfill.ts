// backfillColorReference (issue #19, ADR 0002).
//
// "A confirmed binding (after merchant review) may auto-populate the reference
// for that color/Product if none exists." → create-if-absent. Called inside the
// accept endpoint's transaction once a swatch hex has been sampled from the
// confirmed photo.
//
// Never overwrites an existing row: a merchant-provided reference (or an
// earlier auto one) for the same (shop, product, color) wins. The unique key
// @@unique([shopId, productShopifyId, colorLabel]) makes the upsert idempotent
// — a concurrent/double accept can't create a duplicate, and `update: {}` means
// the existing row's source + hex survive untouched.

import type { Prisma } from "@prisma/client";

// A transaction-scoped Prisma client (what `prisma.$transaction(tx => ...)`
// hands the callback). Narrowed to the one delegate we touch so the helper
// stays easy to call from tests.
export type ColorReferenceTx = Pick<Prisma.TransactionClient, "colorReference">;

export interface BackfillColorReferenceArgs {
  readonly tx: ColorReferenceTx;
  readonly shopId: string;
  readonly productShopifyId: string;
  readonly colorLabel: string;
  readonly hex: string;
}

export async function backfillColorReference(
  args: BackfillColorReferenceArgs,
): Promise<void> {
  const { tx, shopId, productShopifyId, colorLabel, hex } = args;

  await tx.colorReference.upsert({
    where: {
      shopId_productShopifyId_colorLabel: {
        shopId,
        productShopifyId,
        colorLabel,
      },
    },
    create: {
      shopId,
      productShopifyId,
      colorLabel,
      hex,
      source: "AUTO_FROM_CONFIRMED_BINDING",
    },
    // Create-if-absent: a row that already exists (merchant or prior auto) is
    // left exactly as-is. This is the guard that keeps the moat from being
    // corroded by re-confirmations overwriting a merchant swatch.
    update: {},
  });
}
