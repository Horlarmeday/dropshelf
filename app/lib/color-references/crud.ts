// ColorReference CRUD for merchant captures (issue #19, ADR 0002).
//
// The JIT capture modal writes references through here: a pasted hex
// (MERCHANT_HEX) or an eyedropped pixel (MERCHANT_EYEDROPPER). Unlike the
// auto-backfill (create-if-absent), a merchant capture is an explicit, intended
// write, so it upserts: re-capturing a color the merchant already set replaces
// the stored hex with the new merchant value. (Provenance precedence in
// resolveForVLM still keeps merchant > auto; this is merchant overwriting their
// own earlier merchant value, which is the expected "I changed my mind".)

import type { ColorReference, ColorReferenceSource, PrismaClient } from "@prisma/client";

import { normalizeHex } from "./hex";

// Only the merchant-capture sources are valid through this surface; auto rows
// come from backfillColorReference, swatch-file upload is a later slice.
export type MerchantCaptureSource = Extract<
  ColorReferenceSource,
  "MERCHANT_HEX" | "MERCHANT_EYEDROPPER"
>;

export interface UpsertColorReferenceArgs {
  readonly db: Pick<PrismaClient, "colorReference">;
  readonly shopId: string;
  readonly productShopifyId: string;
  readonly colorLabel: string;
  readonly hex: string;
  readonly source: MerchantCaptureSource;
}

export class InvalidHexError extends Error {
  constructor(public readonly value: string) {
    super(`invalid hex: ${value}`);
    this.name = "InvalidHexError";
  }
}

export async function upsertColorReference(
  args: UpsertColorReferenceArgs,
): Promise<ColorReference> {
  const { db, shopId, productShopifyId, colorLabel, source } = args;

  const hex = normalizeHex(args.hex);
  if (hex === null) {
    throw new InvalidHexError(args.hex);
  }

  return db.colorReference.upsert({
    where: {
      shopId_productShopifyId_colorLabel: {
        shopId,
        productShopifyId,
        colorLabel,
      },
    },
    create: { shopId, productShopifyId, colorLabel, hex, source },
    // A merchant re-capturing the same color overwrites with their new value
    // and re-stamps provenance to the new capture method.
    update: { hex, source, swatchR2Key: null },
  });
}
