// Unit tests for the dominant-color sampler (issue #19, ADR 0002).
//
// The sampler reads a background-removed (transparent) PNG's bytes and returns
// the dominant *opaque* color as a hex, or null when there's no confident
// single color. A wrong swatch is worse than none — better to return null and
// fall back to label-only inference than to poison the reference pool.
//
// Fixtures are synthesized with sharp so the expected dominant color is exact
// and the test is self-documenting (no opaque binary blobs in the tree). Pure
// (bytes in, hex|null out) — no R2, no Prisma.

import { describe, expect, it } from "vitest";
import sharp from "sharp";

import { sampleDominantColor } from "../dominantColor";

const SAGE = { r: 0x9c, g: 0xaf, b: 0x88 }; // #9CAF88

// Build a WxH RGBA PNG. `fill` paints the whole canvas; an optional region
// overrides a rectangular sub-area. Pixels with alpha 0 are transparent.
async function makePng(
  width: number,
  height: number,
  fill: { r: number; g: number; b: number; a: number },
  region?: {
    x: number;
    y: number;
    w: number;
    h: number;
    color: { r: number; g: number; b: number; a: number };
  },
): Promise<Buffer> {
  const channels = 4;
  const data = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inRegion =
        region !== undefined &&
        x >= region.x &&
        x < region.x + region.w &&
        y >= region.y &&
        y < region.y + region.h;
      const px = inRegion ? region.color : fill;
      const i = (y * width + x) * channels;
      data[i] = px.r;
      data[i + 1] = px.g;
      data[i + 2] = px.b;
      data[i + 3] = px.a;
    }
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`not a 6-digit hex: ${hex}`);
  return {
    r: parseInt(m[1], 16),
    g: parseInt(m[2], 16),
    b: parseInt(m[3], 16),
  };
}

// Channel-wise distance tolerance. The sampler quantizes RGB into buckets, so
// the returned hex is the bucket centre, not the exact source pixel — allow a
// generous per-channel delta that's still far tighter than "a different color".
function expectHexNear(
  actual: string,
  target: { r: number; g: number; b: number },
  tolerance = 24,
): void {
  const got = hexToRgb(actual);
  expect(Math.abs(got.r - target.r)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(got.g - target.g)).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(got.b - target.b)).toBeLessThanOrEqual(tolerance);
}

describe("sampleDominantColor", () => {
  it("flat sage region on transparent background → hex near #9CAF88", async () => {
    // 64×64 fully transparent, with a 40×40 opaque sage square in the middle.
    const png = await makePng(
      64,
      64,
      { r: 0, g: 0, b: 0, a: 0 },
      { x: 12, y: 12, w: 40, h: 40, color: { ...SAGE, a: 255 } },
    );
    const result = await sampleDominantColor(png);
    expect(result).not.toBeNull();
    expectHexNear(result!.hex, SAGE);
  });

  it("returns a 6-digit hex string", async () => {
    const png = await makePng(
      32,
      32,
      { r: 0, g: 0, b: 0, a: 0 },
      { x: 4, y: 4, w: 24, h: 24, color: { r: 0x33, g: 0x66, b: 0x99, a: 255 } },
    );
    const result = await sampleDominantColor(png);
    expect(result).not.toBeNull();
    expect(result!.hex).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("fully transparent PNG → null (no opaque pixels to sample)", async () => {
    const png = await makePng(48, 48, { r: 10, g: 20, b: 30, a: 0 });
    expect(await sampleDominantColor(png)).toBeNull();
  });

  it("multi-color noise with no dominant color → null", async () => {
    // A checkerboard of many distinct opaque colors: no single quantized
    // bucket clears the coverage threshold, so the sampler refuses to guess.
    const width = 48;
    const height = 48;
    const channels = 4;
    const data = Buffer.alloc(width * height * channels);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * channels;
        // Spread hues widely so quantization never concentrates.
        data[i] = (x * 23 + y * 7) % 256;
        data[i + 1] = (x * 53 + y * 97) % 256;
        data[i + 2] = (x * 131 + y * 197) % 256;
        data[i + 3] = 255;
      }
    }
    const png = await sharp(data, { raw: { width, height, channels } })
      .png()
      .toBuffer();
    expect(await sampleDominantColor(png)).toBeNull();
  });

  it("ignores transparent pixels when computing the dominant color", async () => {
    // 80% transparent, 20% opaque red — the opaque red is the dominant color
    // even though by raw pixel count it's a minority of the canvas.
    const png = await makePng(
      50,
      50,
      { r: 0, g: 0, b: 0, a: 0 },
      { x: 0, y: 0, w: 50, h: 10, color: { r: 0xcc, g: 0x22, b: 0x22, a: 255 } },
    );
    const result = await sampleDominantColor(png);
    expect(result).not.toBeNull();
    expectHexNear(result!.hex, { r: 0xcc, g: 0x22, b: 0x22 });
  });
});
