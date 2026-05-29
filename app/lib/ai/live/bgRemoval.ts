// LiveBgRemovalAdapter — the real background-removal pipeline (issue #15).
//
// Implements the BgRemovalAdapter contract from #13 (widened in #15 to report
// matting quality). The ADR 0004 pipeline runs as one `remove(imageUrl,
// canvas)` call:
//   1. Serverless matting       — fal.ai running BiRefNet. The provider pulls
//      the image from R2 via the signed URL (the model handles input sizing
//      internally, so no source bytes traverse this process for the matte) and
//      we receive the matted RGBA cutout bytes. Wrapped in the fal.ai
//      concurrency limiter. The idempotency key `${assetId}:bg-removal` rides
//      as the provider idempotency header.
//   2. Quality heuristic        — alpha-channel coverage on the cutout decides
//      whether the primary mask is good enough.
//   3. Photoroom fallback       — invoked (TPS-limited) when the primary mask
//      is low-quality OR the primary errored. We keep whichever mask scores
//      higher. Photoroom being invoked does NOT by itself mean low confidence.
//   4. Confidence + degeneracy  — score the FINAL mask (mattingConfidence 0..1,
//      degenerateMask). The worker — not this adapter — owns the review
//      routing; the adapter only reports quality (stays pure: no Prisma/BullMQ).
//   5. sharp composite          — composite the matted subject onto the Brand
//      Canvas (hex fill or pulled canvas image), finalize to PNG. This is the
//      ONE local-bytes step: sharp pulls the cutout + canvas to compose them.
//   6. putObject                — upload the composed PNG to the processed key.
//
// Provider choice: fal.ai + BiRefNet (lower observed cold-start latency than
// Replicate; idempotency header supported). Replicate sits behind the same
// MattingTransport interface, so swapping it is a transport/config change, not
// an adapter rewrite.
//
// Purity: no Prisma, no BullMQ imports. Receives the resolved BrandCanvas + the
// signed raw URL; returns the processed key + cost + quality. Throws
// ProviderError with a numeric statusCode so the worker's retryable(>=500) /
// permanent(<500) branch works unchanged.

import { fal } from "@fal-ai/client";

import { idempotencyKey } from "../../idempotency/index";
import { putObject as realPutObject, signGet as realSignGet } from "../../r2/storage";
import { getFalaiLimiter, getPhotoroomLimiter, type ProviderLimiter } from "../rate-limit";
import { ProviderError } from "../errors";
import type { BgRemovalAdapter, BrandCanvas } from "../types";

// ─────────────────────────────────────────────────────────────────────────
// Tunables (documented in the PR).
// ─────────────────────────────────────────────────────────────────────────

// fal.ai BiRefNet endpoint id.
const FALAI_MODEL = "fal-ai/birefnet/v2";

// Alpha coverage below this fraction means "the primary basically removed
// everything" → try Photoroom. Derived from the confidence band below: a mask
// the confidence model already scores poorly should get a second opinion.
const FALLBACK_CONFIDENCE_THRESHOLD = 0.5;

// A garment on-model or flat-lay plausibly covers ~40–85% of the frame after a
// clean matte. Coverage inside this band scores full confidence; coverage
// within 0.10 of it tapers to zero. Tighter than the fallback gate so a clearly
// implausible subject (tiny speck, near-full frame) is flagged for review even
// when a mask was produced.
const PLAUSIBLE_BAND_LOW = 0.4;
const PLAUSIBLE_BAND_HIGH = 0.85;
const CONFIDENCE_TAPER = 0.1;

// Degenerate bands: an empty/near-empty or near-full mask. <2% or >98% coverage.
const DEGENERATE_LOW = 0.02;
const DEGENERATE_HIGH = 0.98;

// fal.ai BiRefNet billing is per COMPUTE-SECOND ($0.00111/s, verified via the
// fal pricing API), not flat per-image — a typical matte runs a few seconds, so
// ~$0.002–0.005/call. We accrue a flat estimate in integer cents (rounded up so
// we never under-bill the merchant's credit accounting); a later cost-
// reconciliation pass (#27) trues this up against the fal billing API's
// per-request `billable_units`. (The credit charged to the merchant is always
// exactly 1 credit regardless — costCents is internal cost tracking, not the
// merchant price.)
const FALAI_COST_CENTS = 1; // ~$0.002–0.005/call → 1¢ estimate for cost tracking.
// Photoroom fallback hits the v2 `/edit` (Image Editing API) endpoint — the only
// Photoroom path that pulls a remote R2 URL (v1 remove-bg is POST-only multipart,
// which would force bytes through Fly). Photoroom bills v2 `/edit` at its API
// "Plus" tier = $0.10/call (verified May 2026; NOT the $0.02 Basic remove-bg
// rate). The fallback is the single most expensive op in the pipeline, so its
// fire-rate dominates blended per-image cost. See ADR 0004 amendment.
const PHOTOROOM_COST_CENTS = 10; // v2 /edit Plus tier → $0.10/call → 10¢.

// ─────────────────────────────────────────────────────────────────────────
// Dependency seam — production wires fal.ai + Photoroom HTTP + real sharp/R2;
// tests inject fakes (mirrors #14's LiveBindDeps shape).
// ─────────────────────────────────────────────────────────────────────────

export interface MattingResult {
  cutoutBytes: Uint8Array;
  costCents: number;
}

// Minimal sharp surface the adapter needs. Production wires the real sharp;
// tests fake it so no real image decoding happens in the integration suite.
// All raw/canvas byte fetching lives inside the transports + this surface (the
// adapter core issues no `fetch` itself), so tests never touch the network.
export interface SharpSurface {
  alphaCoverageFraction(cutoutBytes: Uint8Array): Promise<number>;
  // canvas is a hex fill or a signed canvas-image URL; the real surface fetches
  // the canvas image, the fake ignores the URL and returns a stub PNG.
  compositeOnCanvas(
    cutoutBytes: Uint8Array,
    canvas: { kind: "hex"; hex: string } | { kind: "image"; imageUrl: string },
  ): Promise<Uint8Array>;
}

export interface LiveBgRemovalDeps {
  // Both providers pull the source image from R2 via the signed URL — no bytes
  // are forwarded through this process for the matte. (sharp's composite is the
  // one local-bytes step.)
  mattingTransport: (req: {
    imageUrl: string;
    idempotencyKey: string;
  }) => Promise<MattingResult>;
  photoroomTransport: (req: { imageUrl: string }) => Promise<MattingResult>;
  sharp: SharpSurface;
  putObject: (key: string, bytes: Uint8Array, contentType: "image/png") => Promise<void>;
  signGet: (key: string, opts?: { ttlSeconds?: number }) => Promise<string>;
  limiters: { falai: ProviderLimiter; photoroom: ProviderLimiter };
  log?: (line: string) => void;
}

let injectedDeps: Partial<LiveBgRemovalDeps> | null = null;

export function __setLiveBgRemovalDeps(deps: Partial<LiveBgRemovalDeps>): void {
  injectedDeps = deps;
}

export function __resetLiveBgRemovalDeps(): void {
  injectedDeps = null;
}

function resolveDeps(): LiveBgRemovalDeps {
  return {
    mattingTransport: injectedDeps?.mattingTransport ?? defaultMattingTransport,
    photoroomTransport: injectedDeps?.photoroomTransport ?? defaultPhotoroomTransport,
    sharp: injectedDeps?.sharp ?? defaultSharpSurface,
    putObject: injectedDeps?.putObject ?? ((key, bytes) => realPutObject(key, bytes, "image/png")),
    signGet: injectedDeps?.signGet ?? ((key, opts) => realSignGet(key, opts)),
    limiters: injectedDeps?.limiters ?? {
      falai: getFalaiLimiter(),
      photoroom: getPhotoroomLimiter(),
    },
    log: injectedDeps?.log,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Quality scoring (pure).
// ─────────────────────────────────────────────────────────────────────────

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

// mattingConfidence in [0,1] from alpha coverage. Full confidence inside the
// plausible-garment band; tapers to zero within CONFIDENCE_TAPER of it; zero
// for degenerate (empty/near-full) coverage.
export function confidenceFromCoverage(coverage: number): number {
  if (coverage <= DEGENERATE_LOW || coverage >= DEGENERATE_HIGH) return 0;
  if (coverage >= PLAUSIBLE_BAND_LOW && coverage <= PLAUSIBLE_BAND_HIGH) return 1;
  const distance =
    coverage < PLAUSIBLE_BAND_LOW
      ? PLAUSIBLE_BAND_LOW - coverage
      : coverage - PLAUSIBLE_BAND_HIGH;
  return clamp01(1 - distance / CONFIDENCE_TAPER);
}

function isDegenerate(coverage: number): boolean {
  return coverage <= DEGENERATE_LOW || coverage >= DEGENERATE_HIGH;
}

// ─────────────────────────────────────────────────────────────────────────
// Adapter
// ─────────────────────────────────────────────────────────────────────────

export class LiveBgRemovalAdapter implements BgRemovalAdapter {
  async remove(
    imageUrl: string,
    canvas: BrandCanvas,
  ): Promise<{
    processedUrl: string;
    processedR2Key: string;
    costCents: number;
    mattingConfidence: number;
    degenerateMask: boolean;
  }> {
    const deps = resolveDeps();
    const log = deps.log ?? (() => {});

    const assetId = extractAssetId(imageUrl);
    if (!assetId) {
      throw new ProviderError(`could not derive assetId from raw URL`, 422, "bg-removal");
    }
    const idemKey = idempotencyKey({ assetId, stage: "bg-removal" });
    const procKey = deriveProcessedKey(imageUrl);

    let costCents = 0;

    // Step 1: primary matting via fal.ai (concurrency-limited). The model pulls
    // the source from R2 via the signed URL and handles input sizing itself, so
    // no source bytes traverse this process for the matte.
    let cutoutBytes: Uint8Array | null = null;
    let primaryError: ProviderError | null = null;
    try {
      const primary = await deps.limiters.falai.schedule(() =>
        deps.mattingTransport({ imageUrl, idempotencyKey: idemKey }),
      );
      cutoutBytes = primary.cutoutBytes;
      costCents += primary.costCents;
    } catch (err) {
      primaryError = toProviderError(err, "falai");
      log(`bg-removal: primary matting failed (${primaryError.statusCode}); evaluating fallback`);
    }

    // Step 2: quality heuristic on the primary mask.
    let coverage = cutoutBytes ? await deps.sharp.alphaCoverageFraction(cutoutBytes) : 0;
    let confidence = cutoutBytes ? confidenceFromCoverage(coverage) : 0;

    // Step 3: Photoroom fallback — on primary error OR a low-quality primary
    // mask. Keep whichever mask scores higher.
    const needsFallback = primaryError !== null || confidence < FALLBACK_CONFIDENCE_THRESHOLD;
    if (needsFallback) {
      try {
        // Photoroom pulls the source from R2 via the signed URL — no bytes
        // traverse this process for the matte.
        const fallback = await deps.limiters.photoroom.schedule(() =>
          deps.photoroomTransport({ imageUrl }),
        );
        costCents += fallback.costCents;
        const fbCoverage = await deps.sharp.alphaCoverageFraction(fallback.cutoutBytes);
        const fbConfidence = confidenceFromCoverage(fbCoverage);
        // Take Photoroom's mask if the primary failed or Photoroom scores better.
        if (cutoutBytes === null || fbConfidence >= confidence) {
          cutoutBytes = fallback.cutoutBytes;
          coverage = fbCoverage;
          confidence = fbConfidence;
        }
      } catch (err) {
        const fbError = toProviderError(err, "photoroom");
        // Both providers failed: surface the more-retryable status so a
        // transient outage retries and a hard rejection fails fast.
        if (cutoutBytes === null) {
          const status = Math.max(primaryError?.statusCode ?? 0, fbError.statusCode);
          throw new ProviderError(
            `matting failed (primary + Photoroom): ${primaryError?.message ?? "n/a"}; ${fbError.message}`,
            status,
            "bg-removal",
          );
        }
        // Primary produced a (poor) mask but Photoroom is down — proceed with
        // the primary; the low confidence routes it to review downstream.
        log(`bg-removal: Photoroom fallback failed (${fbError.statusCode}); using primary mask`);
      }
    }

    if (cutoutBytes === null) {
      // Unreachable in practice (the throw above covers it) but keeps the type
      // narrow and guards a future refactor.
      throw new ProviderError("matting produced no cutout", primaryError?.statusCode ?? 502, "bg-removal");
    }

    // Step 4: confidence + degeneracy assessment on the FINAL mask.
    const mattingConfidence = confidence;
    const degenerateMask = isDegenerate(coverage);

    // Step 5: composite onto the Brand Canvas. Even a degenerate mask gets a
    // best-effort composite so the merchant has something to review.
    const composedBytes = await this.composite(deps, cutoutBytes, canvas);

    // Step 6: upload the composed PNG to the processed key.
    await deps.putObject(procKey, composedBytes, "image/png");
    const processedUrl = await deps.signGet(procKey, { ttlSeconds: 3600 });

    return {
      processedUrl,
      processedR2Key: procKey,
      costCents,
      mattingConfidence,
      degenerateMask,
    };
  }

  private async composite(
    deps: LiveBgRemovalDeps,
    cutoutBytes: Uint8Array,
    canvas: BrandCanvas,
  ): Promise<Uint8Array> {
    if (canvas.kind === "image") {
      if (!canvas.imageR2Key) {
        throw new ProviderError("canvas.kind=image but imageR2Key missing", 422, "bg-removal");
      }
      const canvasUrl = await deps.signGet(canvas.imageR2Key, { ttlSeconds: 3600 });
      return deps.sharp.compositeOnCanvas(cutoutBytes, { kind: "image", imageUrl: canvasUrl });
    }
    return deps.sharp.compositeOnCanvas(cutoutBytes, {
      kind: "hex",
      hex: canvas.hex ?? "#FFFFFF",
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Key derivation — match MockBgRemovalAdapter: derive the processed key and
// the assetId from the input raw URL's key (the interface gives us no
// shopId/dropId). raw → processed, extension → .png.
//
// Issue #61: in production the R2 S3 client runs with `forcePathStyle: true`,
// so signed GET URLs are `{endpoint}/{bucket}/shops/...`. Stripping only the
// host left `{bucket}/shops/...` as the "key" — bytes ended up at
// `{bucket}/shops/...` inside the bucket and `signGet` produced a doubled
// `{endpoint}/{bucket}/{bucket}/...` URL that R2 served as `NoSuchKey` once
// the row was read back through the loader/SSE. We anchor on the canonical
// `shops/{shopId}/drops/{dropId}/raw/{assetId}.{ext}` shape (per
// docs/data-model.md and `app/lib/r2/storage.ts::rawKey`) and discard
// everything before `shops/`. This works under both path-style and
// virtual-host endpoints; on a custom-domain CDN where `shops/` sits at the
// root, the strip is a no-op.
// ─────────────────────────────────────────────────────────────────────────

const RAW_KEY_PREFIX = "shops/";

function deriveProcessedKey(rawUrl: string): string {
  const pathOnly = rawUrl.split("?")[0];
  const shopsIdx = pathOnly.indexOf(RAW_KEY_PREFIX);
  if (shopsIdx < 0) {
    // The raw URL doesn't conform to the documented key shape. Surfacing this
    // as a ProviderError keeps the broken key from ever reaching the DB — the
    // worker's permanent-failure branch will mark the asset FAILED with a
    // diagnosable reason rather than silently stamping a phantom key.
    throw new ProviderError(
      `deriveProcessedKey: raw URL does not contain a 'shops/…/raw/…' key path`,
      422,
      "bg-removal",
    );
  }
  const keyPath = pathOnly.slice(shopsIdx);
  return keyPath.replace("/raw/", "/processed/").replace(/\.[^.]+$/, ".png");
}

function extractAssetId(url: string): string | null {
  const pathOnly = url.split("?")[0];
  const match = pathOnly.match(/\/([a-z0-9]+)\.[a-z]+$/i);
  return match ? match[1] : null;
}

// ─────────────────────────────────────────────────────────────────────────
// Error mapping — provider/SDK errors → ProviderError with a numeric status.
// Network timeouts → 503 (retryable); explicit 4xx / content rejection → 422.
// ─────────────────────────────────────────────────────────────────────────

function toProviderError(err: unknown, provider: string): ProviderError {
  if (err instanceof ProviderError) return err;
  const status = extractStatusCode(err);
  const message = err instanceof Error ? err.message : String(err);
  return new ProviderError(message, status, provider);
}

function extractStatusCode(err: unknown): number {
  if (err && typeof err === "object" && "statusCode" in err) {
    const sc = (err as { statusCode: unknown }).statusCode;
    if (typeof sc === "number") return sc;
  }
  if (err && typeof err === "object" && "status" in err) {
    const s = (err as { status: unknown }).status;
    if (typeof s === "number") return s;
  }
  // Unclassifiable SDK/network error → treat as a transient 503 (retryable).
  return 503;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new ProviderError(`fetch ${res.status} for ${redactUrl(url)}`, res.status, "r2");
  }
  return new Uint8Array(await res.arrayBuffer());
}

function redactUrl(url: string): string {
  return url.split("?")[0];
}

// ─────────────────────────────────────────────────────────────────────────
// Production transports (exercised by the weekly golden-set, mocked in CI).
// ─────────────────────────────────────────────────────────────────────────

let falConfigured = false;
function configureFal(): void {
  if (falConfigured) return;
  const key = process.env.FALAI_API_KEY;
  if (!key) throw new ProviderError("FALAI_API_KEY not set", 503, "falai");
  fal.config({ credentials: key });
  falConfigured = true;
}

const defaultMattingTransport: LiveBgRemovalDeps["mattingTransport"] = async (req) => {
  configureFal();
  try {
    // fal.subscribe's generic input type is the union of every model's input;
    // birefnet/v2 takes `{ image_url, model, output_format, ... }` (verified
    // against the live model schema). We pin:
    //   - model "Matting" — BiRefNet's matting-tuned checkpoint, the right one
    //     for apparel cutouts (vs. the generic "General Use (Light)" default).
    //   - output_format "png" — explicit so an upstream default change can't
    //     silently switch us to webp/gif.
    // fal.subscribe (JS client) supports `headers` as a named option; the
    // gateway recognizes `Idempotency-Key` (the platform-wide idempotency
    // header) and dedups retries that reuse the same key.
    const result = await fal.subscribe(FALAI_MODEL, {
      input: {
        image_url: req.imageUrl,
        model: "Matting" as const,
        output_format: "png" as const,
      },
      headers: { "Idempotency-Key": req.idempotencyKey },
    });
    const data = result.data as { image?: { url?: string } };
    const cutoutUrl = data.image?.url;
    if (!cutoutUrl) {
      throw new ProviderError("fal.ai returned no image url", 422, "falai");
    }
    const cutoutBytes = await fetchBytes(cutoutUrl);
    return { cutoutBytes, costCents: FALAI_COST_CENTS };
  } catch (err) {
    throw toProviderError(err, "falai");
  }
};

const defaultPhotoroomTransport: LiveBgRemovalDeps["photoroomTransport"] = async (req) => {
  const key = process.env.PHOTOROOM_API_KEY;
  if (!key) throw new ProviderError("PHOTOROOM_API_KEY not set", 503, "photoroom");
  // Photoroom Image Editing v2 accepts a remote image URL via GET, so it pulls
  // the source from R2 itself (the signed URL) — no source bytes traverse this
  // process for the matte. We pass:
  //   - imageUrl          — the signed R2 URL (camelCase; v2 query param).
  //   - removeBackground  — true: we only want the cutout, not a generated bg.
  //   - outputSize        — croppedSubject: just the matted subject, no canvas
  //                         fill (we composite onto the Brand Canvas ourselves).
  //   - export.format     — png: transparent RGBA so the alpha survives for the
  //                         coverage heuristic and the sharp composite.
  // (The legacy v1/segment endpoint is POST-only and multipart file-upload only —
  // it cannot pull a remote URL — so the fallback's "no local bytes" property
  // depends on using v2 here. Requires the Plus plan.)
  const url = new URL("https://image-api.photoroom.com/v2/edit");
  url.searchParams.set("imageUrl", req.imageUrl);
  url.searchParams.set("removeBackground", "true");
  url.searchParams.set("outputSize", "croppedSubject");
  url.searchParams.set("export.format", "png");
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", headers: { "x-api-key": key } });
  } catch (err) {
    throw toProviderError(err, "photoroom");
  }
  if (!res.ok) {
    throw new ProviderError(`photoroom HTTP ${res.status}`, res.status, "photoroom");
  }
  const cutoutBytes = new Uint8Array(await res.arrayBuffer());
  return { cutoutBytes, costCents: PHOTOROOM_COST_CENTS };
};

// Real sharp surface — used in production; tests inject a fake. Imported lazily
// so the unit-test process (which never touches sharp) doesn't load the native
// binary.
const defaultSharpSurface: SharpSurface = {
  async alphaCoverageFraction(cutoutBytes) {
    const { default: sharp } = await import("sharp");
    // Sum the alpha channel and divide by the max possible (255 * pixels).
    const img = sharp(Buffer.from(cutoutBytes)).ensureAlpha();
    const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
    const channels = info.channels;
    const pixels = info.width * info.height;
    if (pixels === 0) return 0;
    let alphaSum = 0;
    for (let i = channels - 1; i < data.length; i += channels) {
      alphaSum += data[i];
    }
    return alphaSum / (255 * pixels);
  },
  async compositeOnCanvas(cutoutBytes, canvas) {
    const { default: sharp } = await import("sharp");
    const cut = sharp(Buffer.from(cutoutBytes)).ensureAlpha();
    const { info } = await cut.raw().toBuffer({ resolveWithObject: true });
    const width = info.width;
    const height = info.height;

    let base: import("sharp").Sharp;
    if (canvas.kind === "hex") {
      base = sharp({
        create: { width, height, channels: 4, background: hexToRgba(canvas.hex) },
      });
    } else {
      const canvasBytes = await fetchBytes(canvas.imageUrl);
      base = sharp(Buffer.from(canvasBytes)).resize(width, height, { fit: "cover" });
    }
    return new Uint8Array(
      await base
        .composite([{ input: await cut.png().toBuffer() }])
        .png()
        .toBuffer(),
    );
  },
};

function hexToRgba(hex: string): { r: number; g: number; b: number; alpha: number } {
  const normalized = hex.replace("#", "");
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return { r: r || 0, g: g || 0, b: b || 0, alpha: 1 };
}
