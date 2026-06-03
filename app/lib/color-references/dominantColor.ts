// Dominant-color sampler (issue #19, ADR 0002).
//
// Reads a background-removed (transparent) PNG's bytes and returns the dominant
// *opaque* color as a hex, or null when there's no confident single color.
//
// The auto-backfill (a confirmed binding seeding a ColorReference) feeds this
// hex into the reference pool. A wrong swatch is worse than none — it poisons
// every future classify for that (Product, Color) — so the sampler is
// deliberately conservative: it samples only opaque pixels, quantizes them into
// coarse RGB buckets, takes the mode, and requires that bucket to cover at
// least MIN_COVERAGE of the opaque pixels. Below that threshold (noisy /
// multi-color cutouts) it returns null and the binding falls back to label-only
// inference.
//
// Pure: bytes in, { hex } | null out. No R2, no Prisma. `sharp` is already a
// project dependency (it composites cutouts in bg-removal).

import sharp from "sharp";

// Opaque means alpha at or above this. Background-removal leaves anti-aliased
// edge pixels with partial alpha; treating only near-solid pixels as "the
// garment" keeps the mode clean.
const MIN_ALPHA = 200;

// Quantization step per channel. 32 → 8 buckets per channel (512 total). Coarse
// enough that white-balance jitter on a flat color lands in one bucket, fine
// enough that genuinely different colors stay apart.
const QUANT_STEP = 32;

// The dominant bucket must cover at least this fraction of opaque pixels, else
// we refuse to guess. Tuned so a flat garment color clears it easily while a
// busy / multi-color cutout does not.
const MIN_COVERAGE = 0.25;

// Cap the work: downscale large cutouts before sampling. The dominant color is
// scale-invariant, and a 256² sample is plenty to find the mode while bounding
// per-call memory and CPU.
const SAMPLE_EDGE = 256;

export interface DominantColor {
  readonly hex: string;
}

function bucketIndex(value: number): number {
  return Math.floor(value / QUANT_STEP);
}

// Centre of a quantized bucket, clamped to [0, 255]. Using the centre (rather
// than the lower edge) keeps the returned hex closer to the true color.
function bucketCentre(index: number): number {
  return Math.min(255, index * QUANT_STEP + Math.floor(QUANT_STEP / 2));
}

function toHexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

export async function sampleDominantColor(
  bytes: Buffer | Uint8Array,
): Promise<DominantColor | null> {
  // Decode to raw RGBA at a bounded resolution. ensureAlpha() guarantees a
  // 4th channel even for opaque-only sources so the stride math is uniform.
  const { data, info } = await sharp(bytes)
    .resize(SAMPLE_EDGE, SAMPLE_EDGE, { fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const channels = info.channels;
  if (channels < 4) {
    // ensureAlpha should prevent this; guard so we never index past the row.
    return null;
  }

  const counts = new Map<number, number>();
  let opaqueCount = 0;

  for (let i = 0; i < data.length; i += channels) {
    const a = data[i + 3];
    if (a < MIN_ALPHA) {
      continue;
    }
    opaqueCount += 1;
    const rb = bucketIndex(data[i]);
    const gb = bucketIndex(data[i + 1]);
    const bb = bucketIndex(data[i + 2]);
    const key = (rb << 16) | (gb << 8) | bb;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  if (opaqueCount === 0) {
    return null;
  }

  let bestKey = -1;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestKey = key;
    }
  }

  if (bestKey < 0 || bestCount / opaqueCount < MIN_COVERAGE) {
    return null;
  }

  const r = bucketCentre((bestKey >> 16) & 0xff);
  const g = bucketCentre((bestKey >> 8) & 0xff);
  const b = bucketCentre(bestKey & 0xff);

  return { hex: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}` };
}
