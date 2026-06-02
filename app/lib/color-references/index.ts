// Color Reference manager — public surface (issue #19, ADR 0002).
//
// The moat: a per-Product, per-color ground-truth swatch/hex that the VLM uses
// to disambiguate brand-specific color labels. Reference is optional; skipping
// never blocks the pipeline. Every confirmed binding can seed a reference, so
// matches compound over time.

export { sampleDominantColor, type DominantColor } from "./dominantColor";
export {
  backfillColorReference,
  type BackfillColorReferenceArgs,
  type ColorReferenceTx,
} from "./backfill";
export {
  resolveForVLM,
  pickActive,
  type ResolvedColorReference,
} from "./resolveForVLM";
export {
  upsertColorReference,
  InvalidHexError,
  type MerchantCaptureSource,
  type UpsertColorReferenceArgs,
} from "./crud";
export { isValidHex, normalizeHex } from "./hex";
