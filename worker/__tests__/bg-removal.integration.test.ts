// Integration tests for the bg-removal worker + LiveBgRemovalAdapter (issue
// #15). Real Postgres, real BullMQ; the fal.ai matting transport, the Photoroom
// transport, `sharp`, `putObject`, and `signGet` are fakes injected through the
// adapter's test seam (__setLiveBgRemovalDeps) — mirroring how #14's
// bind-shopify test injects a fake Shopify transport. We never mock the adapter
// itself; the adapter assembles the request, parses the response, runs the
// fallback, computes the matting heuristic, and accrues cost for real against
// the fakes.
//
// AI_PROVIDER_BG_REMOVAL=live flips only the BG-removal stage to live; safety
// stays mock (it runs first and allows by default), and we stop the pipeline at
// BG_REMOVED / CLASSIFIED by not running the bind worker (and forcing classify
// to mock where it runs).

import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import { buildRedisConnection } from "../queues/index";
import type { BgRemovalJobData, ClassifyJobData } from "../queues/index";
import { bgRemovalProcessor } from "../queues/bg-removal";
import { classifyProcessor } from "../queues/classify";
import { makeShop, makeDrop, makeAsset } from "../../app/lib/test/factories";
import {
  __setLiveBgRemovalDeps,
  __resetLiveBgRemovalDeps,
  type LiveBgRemovalDeps,
} from "../../app/lib/ai/live/bgRemoval";
import {
  __setLiveSafetyDeps,
  __resetLiveSafetyDeps,
} from "../../app/lib/ai/live/safety";
import { ProviderError } from "../../app/lib/ai/errors";
import { processedKey } from "../../app/lib/r2/storage";
import { subscribe } from "../../app/lib/events/bus";
import type { PipelineEvent } from "../lib/events";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const SECRET_KEY_SENTINEL = "FALAI_TEST_KEY_DO_NOT_LOG";
// Mirror production R2 URL shape: path-style endpoint + bucket as first path
// segment. Issue #61: the adapter's `deriveProcessedKey` previously stripped
// only the host and treated the `{bucket}/...` remainder as the R2 key,
// stamping a bucket-prefixed key on the DB row while `putObject` wrote bytes
// at that wrong location — `signGet(r2KeyProcessed)` then 404'd because the
// re-signed URL ended up `{host}/{bucket}/{bucket}/{key}`. The production fake
// signGet below mirrors that shape so the bug actually reproduces in tests.
const FAKE_R2_BUCKET = "dropshelf-test-bucket";
const FAKE_R2_HOST = "https://acct.r2.cloudflarestorage.com";

const prisma = new PrismaClient();
let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

// ─────────────────────────────────────────────────────────────────────────
// Fake provider transports + sharp. The adapter inspects cutout bytes to
// compute the alpha-coverage heuristic, so the fakes return a tiny RGBA buffer
// whose alpha coverage we control via a sentinel value, and the fake sharp
// reports coverage from that sentinel. This keeps the test free of real image
// decoding while still exercising the adapter's branch logic for real.
// ─────────────────────────────────────────────────────────────────────────

// A "cutout" is a tagged byte buffer: first byte encodes alpha-coverage %.
function cutout(coveragePct: number, tag = "cut"): Uint8Array {
  const head = Buffer.from(`${tag}:${coveragePct}:`);
  return Uint8Array.from([...head, coveragePct]);
}

function coverageOf(bytes: Uint8Array): number {
  return bytes[bytes.length - 1];
}

interface Captured {
  mattingCalls: Array<{ imageUrl: string; idempotencyKey: string }>;
  photoroomCalls: number;
  putObjectCalls: Array<{ key: string; contentType: string }>;
  signGetCalls: string[];
}

function makeDeps(opts: {
  matting?: (req: {
    imageUrl: string;
    idempotencyKey: string;
  }) => Promise<{ cutoutBytes: Uint8Array; costCents: number }>;
  photoroom?: () => Promise<{ cutoutBytes: Uint8Array; costCents: number }>;
}): { deps: Partial<LiveBgRemovalDeps>; captured: Captured } {
  const captured: Captured = {
    mattingCalls: [],
    photoroomCalls: 0,
    putObjectCalls: [],
    signGetCalls: [],
  };

  const deps: Partial<LiveBgRemovalDeps> = {
    mattingTransport: async (req) => {
      captured.mattingCalls.push(req);
      if (opts.matting) return opts.matting(req);
      return { cutoutBytes: cutout(55), costCents: 4 };
    },
    photoroomTransport: async () => {
      captured.photoroomCalls += 1;
      if (opts.photoroom) return opts.photoroom();
      return { cutoutBytes: cutout(60, "pr"), costCents: 6 };
    },
    // Fake sharp surface: alpha coverage is read from the cutout sentinel;
    // composite returns a PNG buffer.
    sharp: {
      alphaCoverageFraction: async (bytes: Uint8Array) => coverageOf(bytes) / 100,
      compositeOnCanvas: async () => Buffer.from("composited-png"),
    },
    putObject: async (key, _bytes, contentType) => {
      captured.putObjectCalls.push({ key, contentType });
    },
    signGet: async (key) => {
      captured.signGetCalls.push(key);
      // Production-shape signed URL: path-style endpoint + bucket as the first
      // path segment (AWS SDK with `forcePathStyle: true` produces this). The
      // adapter's `deriveProcessedKey` must strip the bucket too — issue #61.
      return `${FAKE_R2_HOST}/${FAKE_R2_BUCKET}/${key}?sig=x`;
    },
    // Instant-resolve limiters under the test (no real throttling).
    limiters: {
      falai: { schedule: (fn) => fn() },
      photoroom: { schedule: (fn) => fn() },
    },
    log: () => {},
  };

  return { deps, captured };
}

interface Seeded {
  shopId: string;
  dropId: string;
  assetId: string;
}

async function seed(
  opts: { brandCanvasR2Key?: string; brandCanvasHex?: string } = {},
): Promise<Seeded> {
  const shop = await makeShop(prisma, {
    subscriptionStatus: "ACTIVE",
    planTier: "STARTER",
    creditBalanceCache: 100,
    brandCanvasHex: opts.brandCanvasHex ?? "#4A90D9",
    brandCanvasR2Key: opts.brandCanvasR2Key,
  });
  await prisma.creditTransaction.create({
    data: { shopId: shop.id, delta: 100, reason: "WELCOME_GRANT" },
  });

  const productShopifyId = `gid://shopify/Product/${uniq()}`;
  const variantShopifyId = `gid://shopify/ProductVariant/${uniq()}`;
  const drop = await makeDrop(prisma, shop.id, {
    state: "PROCESSING",
    variantSnapshot: [
      {
        productId: productShopifyId,
        variantId: variantShopifyId,
        productTitle: "Classic Tee",
        color: "Heather Grey",
        size: "M",
        position: 1,
      },
    ],
    scopedProductIds: [productShopifyId],
  });

  const asset = await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });
  // Put the asset id into r2KeyRaw so the mock classify/safety adapters can
  // match it and the live bg adapter derives the processed key from it.
  const keyWithId = `shops/${shop.id}/drops/${drop.id}/raw/${asset.id}.jpg`;
  await prisma.asset.update({ where: { id: asset.id }, data: { r2KeyRaw: keyWithId } });

  return { shopId: shop.id, dropId: drop.id, assetId: asset.id };
}

async function cleanup(s: Seeded): Promise<void> {
  await prisma.binding.deleteMany({ where: { dropId: s.dropId } }).catch(() => {});
  await prisma.asset.deleteMany({ where: { dropId: s.dropId } }).catch(() => {});
  await prisma.drop.deleteMany({ where: { id: s.dropId } }).catch(() => {});
  await prisma.creditTransaction.deleteMany({ where: { shopId: s.shopId } }).catch(() => {});
  await prisma.shop.deleteMany({ where: { id: s.shopId } }).catch(() => {});
}

// Run bg-removal (and optionally classify) workers until the asset reaches a
// target status. Returns the classify-stage spy count so we can assert whether
// the VLM call was spent.
async function runPipeline(
  s: Seeded,
  opts: { withClassify?: boolean; until: (s: string) => boolean; timeoutMs?: number },
): Promise<{ classifyRuns: number }> {
  const bgQueue = new Queue<BgRemovalJobData>("bg-removal", {
    connection: buildRedisConnection(TEST_REDIS_URL),
  });
  const classifyQueue = new Queue<ClassifyJobData>("classify", {
    connection: buildRedisConnection(TEST_REDIS_URL),
  });
  await bgQueue.drain(true);
  await classifyQueue.drain(true);

  let classifyRuns = 0;
  const workers: Worker[] = [];

  const bgWorker = new Worker(
    "bg-removal",
    (j: Job<BgRemovalJobData>) => bgRemovalProcessor(j),
    { connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
  );
  await bgWorker.waitUntilReady();
  workers.push(bgWorker);

  if (opts.withClassify) {
    const classifyWorker = new Worker(
      "classify",
      (j: Job<ClassifyJobData>) => {
        classifyRuns += 1;
        return classifyProcessor(j);
      },
      { connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
    );
    await classifyWorker.waitUntilReady();
    workers.push(classifyWorker);
  }

  await bgQueue.add(
    "bg-removal",
    { assetId: s.assetId, sourceR2Key: "", dropId: s.dropId, shopId: s.shopId },
    { jobId: `${s.assetId}--bg`, attempts: 3, backoff: { type: "exponential", delay: 150 } },
  );

  const timeoutMs = opts.timeoutMs ?? 20_000;
  const deadline = Date.now() + timeoutMs;
  let reached = false;
  while (Date.now() < deadline) {
    const a = await prisma.asset.findUniqueOrThrow({
      where: { id: s.assetId },
      select: { pipelineStatus: true },
    });
    if (opts.until(a.pipelineStatus)) {
      reached = true;
      break;
    }
    await delay(150);
  }

  for (const w of workers) await w.close().catch(() => {});
  await bgQueue.drain(true).catch(() => {});
  await classifyQueue.drain(true).catch(() => {});
  await bgQueue.close();
  await classifyQueue.close();

  if (!reached) throw new Error(`asset ${s.assetId} never reached target within ${timeoutMs}ms`);
  return { classifyRuns };
}

beforeEach(() => {
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.AI_PROVIDER = "mock";
  process.env.AI_PROVIDER_BG_REMOVAL = "live";
  process.env.AI_PROVIDER_SHOPIFY_BIND = "mock";
});

afterEach(() => {
  __resetLiveBgRemovalDeps();
  delete process.env.AI_PROVIDER_BG_REMOVAL;
});

describe("bg-removal live adapter — happy path (good mask, no Photoroom)", () => {
  it("composites the primary cutout, sets r2KeyProcessed, BG_REMOVED, debits once", async () => {
    const s = await seed();
    const { deps, captured } = makeDeps({
      matting: async () => ({ cutoutBytes: cutout(55), costCents: 4 }),
    });
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED" || st === "FAILED" });

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).not.toBe("FAILED");
      expect(a.r2KeyProcessed).toBeTruthy();
      expect(a.r2KeyProcessed).toContain("/processed/");
      // matting (4) + safety (0). Mock 5¢ must NOT appear.
      expect(a.costCents).toBe(4);

      expect(captured.photoroomCalls).toBe(0);
      expect(captured.putObjectCalls).toHaveLength(1);
      expect(captured.putObjectCalls[0].contentType).toBe("image/png");

      // ADR 0004 byte-handoff invariant (issue #61): the row's r2KeyProcessed
      // must be byte-equal to the key passed to putObject — *and* to the
      // canonical processedKey() shape (no bucket prefix leaked from the signed
      // raw URL). Either inequality would leave the row referencing a key with
      // no object behind it → NoSuchKey on the processed thumbnails.
      const canonical = processedKey({
        shopId: s.shopId,
        dropId: s.dropId,
        assetId: s.assetId,
        extension: "png",
      });
      expect(a.r2KeyProcessed).toBe(canonical);
      expect(a.r2KeyProcessed).toBe(captured.putObjectCalls[0].key);

      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(1);
    } finally {
      await cleanup(s);
    }
  });

  it("passes the {assetId}:bg-removal idempotency key to the matting transport", async () => {
    const s = await seed();
    const { deps, captured } = makeDeps({});
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED" });
      expect(captured.mattingCalls).toHaveLength(1);
      expect(captured.mattingCalls[0].idempotencyKey).toBe(`${s.assetId}:bg-removal`);
    } finally {
      await cleanup(s);
    }
  });
});

describe("bg-removal live adapter — Photoroom fallback", () => {
  it("invokes Photoroom when the primary mask is low-coverage; cost sums both", async () => {
    const s = await seed();
    // Primary returns a poor mask (1% coverage → below fallback threshold).
    const { deps, captured } = makeDeps({
      matting: async () => ({ cutoutBytes: cutout(1), costCents: 4 }),
      photoroom: async () => ({ cutoutBytes: cutout(55, "pr"), costCents: 6 }),
    });
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED" });
      expect(captured.photoroomCalls).toBe(1);
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.costCents).toBe(4 + 6);
    } finally {
      await cleanup(s);
    }
  });

  it("falls back to Photoroom when the primary throws 5xx (no retryable surfaced)", async () => {
    const s = await seed();
    const { deps, captured } = makeDeps({
      matting: async () => {
        throw new ProviderError("fal.ai 503", 503, "falai");
      },
      photoroom: async () => ({ cutoutBytes: cutout(55, "pr"), costCents: 6 }),
    });
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED" });
      expect(captured.photoroomCalls).toBe(1);
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).not.toBe("FAILED");
    } finally {
      await cleanup(s);
    }
  });
});

describe("bg-removal live adapter — error propagation", () => {
  it("both providers 5xx → retryable ProviderError; eventual success debits once", async () => {
    const s = await seed();
    let mattingAttempts = 0;
    const { deps } = makeDeps({
      matting: async () => {
        mattingAttempts += 1;
        if (mattingAttempts <= 1) throw new ProviderError("fal.ai 503", 503, "falai");
        return { cutoutBytes: cutout(55), costCents: 4 };
      },
      photoroom: async () => {
        // First attempt: Photoroom also down. Subsequent: not reached (matting ok).
        throw new ProviderError("photoroom 503", 503, "photoroom");
      },
    });
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, {
        until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED",
        timeoutMs: 30_000,
      });
      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(1);
    } finally {
      await cleanup(s);
    }
  });

  it("permanent 4xx from both providers → asset FAILED, no debit", async () => {
    const s = await seed();
    const { deps } = makeDeps({
      matting: async () => {
        throw new ProviderError("content rejected", 422, "falai");
      },
      photoroom: async () => {
        throw new ProviderError("content rejected", 422, "photoroom");
      },
    });
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "FAILED" });
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("FAILED");
      expect(a.failureReason).toBeTruthy();
      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(0);
    } finally {
      await cleanup(s);
    }
  });
});

describe("bg-removal live adapter — Brand Canvas image", () => {
  it("pulls the canvas image via signGet when brandCanvasR2Key is set", async () => {
    const canvasKey = "shops/canvas/brand-canvas.png";
    const s = await seed({ brandCanvasR2Key: canvasKey });
    const { deps, captured } = makeDeps({});
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED" });
      expect(captured.signGetCalls).toContain(canvasKey);
    } finally {
      await cleanup(s);
    }
  });
});

describe("bg-removal live adapter — low-matting review routing (policy comment)", () => {
  it("degenerate mask → review without spending the VLM call; debits once; Drop stays PROCESSING", async () => {
    const s = await seed();
    // 0% coverage → degenerate (empty mask) even after Photoroom (also degenerate).
    // `captured` is read after runPipeline to assert the degenerate branch's
    // putObject + r2KeyProcessed key-equality invariant (issue #61).
    const { deps, captured } = makeDeps({
      matting: async () => ({ cutoutBytes: cutout(0), costCents: 4 }),
      photoroom: async () => ({ cutoutBytes: cutout(0, "pr"), costCents: 6 }),
    });
    __setLiveBgRemovalDeps(deps);

    // Capture the bus events for this Drop. The degenerate path jumps straight
    // to CLASSIFIED in the DB but must still emit the intermediate classify
    // transitions, or the SSE consumer's classify stage bar never advances for
    // these assets (issue #16, verifier finding #3).
    const events: PipelineEvent[] = [];
    const unsubscribe = await subscribe(
      s.dropId,
      (e) => events.push(e),
      { redisUrl: TEST_REDIS_URL },
    );
    try {
      const { classifyRuns } = await runPipeline(s, {
        withClassify: true,
        until: (st) => st === "CLASSIFIED" || st === "FAILED",
      });

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("CLASSIFIED");

      // Issue #61: even on the degenerate branch the adapter composites + uploads
      // (best-effort PNG for review) and the row must reference the *exact* key
      // putObject wrote — i.e. the canonical processedKey() shape, no bucket
      // prefix leaked from the signed raw URL.
      expect(captured.putObjectCalls).toHaveLength(1);
      const canonical = processedKey({
        shopId: s.shopId,
        dropId: s.dropId,
        assetId: s.assetId,
        extension: "png",
      });
      expect(a.r2KeyProcessed).toBe(canonical);
      expect(a.r2KeyProcessed).toBe(captured.putObjectCalls[0].key);

      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.reviewState).toBe("PENDING_REVIEW");
      expect(binding.reviewReason).toBe("LOW_MATTING_CONFIDENCE");

      // VLM call must NOT have run.
      expect(classifyRuns).toBe(0);

      // The classify stage transitions are emitted even though the VLM was
      // skipped, so the live progress UI walks BG_REMOVED → CLASSIFYING →
      // CLASSIFIED for this asset.
      const types = events.map((e) => e.type);
      expect(types).toContain("asset.bg-removal.completed");
      expect(types).toContain("asset.classify.started");
      expect(types).toContain("asset.classify.completed");
      expect(types.indexOf("asset.classify.started")).toBeLessThan(
        types.indexOf("asset.classify.completed"),
      );

      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(1);

      const drop = await prisma.drop.findUniqueOrThrow({ where: { id: s.dropId } });
      expect(drop.state).toBe("PROCESSING");
    } finally {
      await unsubscribe();
      await cleanup(s);
    }
  });

  it("low matting confidence (non-degenerate) → classify runs, binding forced to PENDING_REVIEW", async () => {
    const s = await seed();
    // 30% coverage: not degenerate, but the confidence score lands below
    // MATTING_REVIEW_THRESHOLD (the adapter maps mid-band coverage to a low
    // score). Even after Photoroom (also 30%), it stays low.
    const { deps } = makeDeps({
      matting: async () => ({ cutoutBytes: cutout(30), costCents: 4 }),
      photoroom: async () => ({ cutoutBytes: cutout(30, "pr"), costCents: 6 }),
    });
    __setLiveBgRemovalDeps(deps);

    // Fake VLM returns HIGH confidence — must still be overridden to review.
    const { __setVlmResponseFor, __resetVlmOverrides } = await import("../../app/lib/ai/mock/vlm");
    __setVlmResponseFor(s.assetId, { confidence: 0.95 });

    try {
      const { classifyRuns } = await runPipeline(s, {
        withClassify: true,
        until: (st) => st === "CLASSIFIED" || st === "FAILED",
      });

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("CLASSIFIED");
      expect(classifyRuns).toBeGreaterThanOrEqual(1);

      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.reviewState).toBe("PENDING_REVIEW");
      expect(binding.reviewReason).toBe("LOW_MATTING_CONFIDENCE");

      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(1);
    } finally {
      __resetVlmOverrides();
      await cleanup(s);
    }
  });

  it("good mask → unchanged happy path (auto-bind, reviewReason null)", async () => {
    const s = await seed();
    const { deps } = makeDeps({ matting: async () => ({ cutoutBytes: cutout(55), costCents: 4 }) });
    __setLiveBgRemovalDeps(deps);

    const { __setVlmResponseFor, __resetVlmOverrides } = await import("../../app/lib/ai/mock/vlm");
    __setVlmResponseFor(s.assetId, { confidence: 0.95 });

    try {
      await runPipeline(s, {
        withClassify: true,
        until: (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND",
      });
      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.reviewState).toBe("AUTO_BOUND");
      expect(binding.reviewReason).toBeNull();
    } finally {
      __resetVlmOverrides();
      await cleanup(s);
    }
  });
});

describe("bg-removal worker — idempotent re-run on a row already past BG_REMOVAL", () => {
  // Issue #61 invariant: every write of `r2KeyProcessed` must reference a key
  // whose object was actually `putObject`'d in the same `remove()` call. The
  // outer guard at worker/queues/bg-removal.ts:53 short-circuits the whole
  // processor before the adapter runs once the row is already past BG_REMOVAL.
  // This test pins that behavior: a replay of a BG_REMOVED asset must NOT
  // touch r2KeyProcessed and must NOT call the BG-removal adapter (no second
  // putObject, no second debit) — anything else risks the original bug:
  // stamping a fresh key onto the row in a path that may bypass the byte
  // upload (e.g. if the second putObject silently fails or the key shape
  // drifts on re-derivation).
  it("no-ops without re-running the adapter, leaves r2KeyProcessed and credits untouched", async () => {
    const s = await seed();
    const originalKey = "shops/legacy/drops/legacy/processed/legacy.png";

    // Pre-seed the asset as already past BG_REMOVAL with an existing
    // r2KeyProcessed. The drop is already PROCESSING from seed().
    await prisma.asset.update({
      where: { id: s.assetId },
      data: { pipelineStatus: "BG_REMOVED", r2KeyProcessed: originalKey },
    });
    const beforeBalance = (
      await prisma.shop.findUniqueOrThrow({
        where: { id: s.shopId },
        select: { creditBalanceCache: true },
      })
    ).creditBalanceCache;

    const { deps, captured } = makeDeps({});
    __setLiveBgRemovalDeps(deps);
    try {
      // Drive the bg-removal worker directly. The outer guard at
      // `bg-removal.ts:53` returns before the adapter is called, so the
      // pipeline never advances; we wait briefly then assert no mutation
      // occurred. `runPipeline` doesn't fit (it requires a target status that
      // never changes), so we hand-roll a minimal worker loop here.
      const bgQueue = new Queue<BgRemovalJobData>("bg-removal", {
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      await bgQueue.drain(true);
      const bgWorker = new Worker(
        "bg-removal",
        (j: Job<BgRemovalJobData>) => bgRemovalProcessor(j),
        { connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
      );
      await bgWorker.waitUntilReady();
      try {
        await bgQueue.add(
          "bg-removal",
          { assetId: s.assetId, sourceR2Key: "", dropId: s.dropId, shopId: s.shopId },
          { jobId: `${s.assetId}--bg-replay`, attempts: 1 },
        );
        // Wait for the job to complete (it short-circuits, so this is fast).
        const deadline = Date.now() + 5_000;
        let drained = false;
        while (Date.now() < deadline) {
          const counts = await bgQueue.getJobCounts("waiting", "active", "completed");
          if ((counts.completed ?? 0) >= 1 && (counts.active ?? 0) === 0) {
            drained = true;
            break;
          }
          await delay(100);
        }
        if (!drained) throw new Error("bg-removal replay job never completed");
      } finally {
        await bgWorker.close().catch(() => {});
        await bgQueue.drain(true).catch(() => {});
        await bgQueue.close();
      }

      // The adapter was never invoked: no putObject, no matting call.
      expect(captured.mattingCalls).toHaveLength(0);
      expect(captured.putObjectCalls).toHaveLength(0);

      // The row is unchanged.
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("BG_REMOVED");
      expect(a.r2KeyProcessed).toBe(originalKey);

      // No extra credit debit was recorded.
      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(0);

      // Balance is untouched.
      const afterBalance = (
        await prisma.shop.findUniqueOrThrow({
          where: { id: s.shopId },
          select: { creditBalanceCache: true },
        })
      ).creditBalanceCache;
      expect(afterBalance).toBe(beforeBalance);
    } finally {
      await cleanup(s);
    }
  });
});

describe("bg-removal live adapter — live safety rejects non-apparel before BG cost", () => {
  afterEach(() => {
    __resetLiveSafetyDeps();
    delete process.env.AI_PROVIDER_SAFETY;
  });

  it("REJECTED with no debit and no BG-removal cost (safety runs first)", async () => {
    process.env.AI_PROVIDER_SAFETY = "live";
    const s = await seed();

    // Live safety transport: clean (unblocked) call, classifies as non-apparel.
    __setLiveSafetyDeps({
      transport: async () => ({
        blocked: false,
        json: { isApparel: false, isSafe: true },
        usage: { inputTokens: 50, outputTokens: 5 },
      }),
      limiter: { schedule: (fn) => fn() },
      log: () => {},
    });

    // BG-removal stays live but must never be reached.
    const { deps, captured } = makeDeps({});
    __setLiveBgRemovalDeps(deps);

    try {
      await runPipeline(s, { until: (st) => st === "REJECTED" || st === "BG_REMOVED" || st === "FAILED" });

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("REJECTED");
      expect(a.failureReason).toBe("not_apparel");
      // The safety call's token cost accrues even on reject (issue: "costCents
      // accrues even on reject"), but the (much larger) BG-removal cost never
      // does — proving safety gated before BG cost. The fake safety usage maps
      // to ≤1¢; the BG matting cost in makeDeps is 4¢.
      expect(a.costCents).toBeLessThanOrEqual(1);

      // BG-removal matting was never invoked.
      expect(captured.mattingCalls).toHaveLength(0);

      const debits = await prisma.creditTransaction.findMany({
        where: { shopId: s.shopId, reason: "BG_REMOVAL_DEBIT", assetId: s.assetId },
      });
      expect(debits).toHaveLength(0);
    } finally {
      await cleanup(s);
    }
  });
});

describe("bg-removal live adapter — no key leakage", () => {
  it("never logs the provider API key", async () => {
    const s = await seed();
    const logs: string[] = [];
    const { deps } = makeDeps({});
    deps.log = (line: string) => logs.push(line);
    __setLiveBgRemovalDeps(deps);
    try {
      await runPipeline(s, { until: (st) => st === "BG_REMOVED" || st === "CLASSIFIED" });
      expect(logs.join("\n")).not.toContain(SECRET_KEY_SENTINEL);
    } finally {
      await cleanup(s);
    }
  });
});
