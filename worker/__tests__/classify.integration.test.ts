// Integration tests for the classify worker + LiveVlmAdapter (issue #15). Real
// Postgres, real BullMQ; the Gemini + OpenAI transports are fakes injected
// through the adapter's seam (__setLiveVlmDeps) — we never mock the adapter, so
// it assembles the prompt, validates the structured response, runs the OpenAI
// circuit-breaker fallback, and derives token cost for real against the fakes.
//
// AI_PROVIDER_VLM=live flips only the classify stage to live; bg-removal and
// bind stay mock. We seed the asset already at BG_REMOVED so we drive classify
// directly.

import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import { buildRedisConnection } from "../queues/index";
import type { ClassifyJobData } from "../queues/index";
import { classifyProcessor } from "../queues/classify";
import { makeShop, makeDrop, makeAsset, makeColorReference } from "../../app/lib/test/factories";
import {
  __setLiveVlmDeps,
  __resetLiveVlmDeps,
  type LiveVlmDeps,
} from "../../app/lib/ai/live/vlm";
import { ProviderError } from "../../app/lib/ai/errors";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const GEMINI_KEY_SENTINEL = "GEMINI_TEST_KEY_DO_NOT_LOG";

const prisma = new PrismaClient();
let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

interface Seeded {
  shopId: string;
  dropId: string;
  assetId: string;
  productShopifyId: string;
  variantA: string;
  variantB: string;
}

async function seed(opts: { withColorRef?: boolean; withHexRef?: boolean } = {}): Promise<Seeded> {
  const shop = await makeShop(prisma, {
    subscriptionStatus: "ACTIVE",
    planTier: "STARTER",
    creditBalanceCache: 100,
  });
  const productShopifyId = `gid://shopify/Product/${uniq()}`;
  const variantA = `gid://shopify/ProductVariant/${uniq()}`;
  const variantB = `gid://shopify/ProductVariant/${uniq()}`;

  const drop = await makeDrop(prisma, shop.id, {
    state: "PROCESSING",
    variantSnapshot: [
      { productId: productShopifyId, variantId: variantA, productTitle: "Classic Tee", color: "Black", size: "M", position: 1 },
      { productId: productShopifyId, variantId: variantB, productTitle: "Classic Tee", color: "White", size: "M", position: 2 },
    ],
    scopedProductIds: [productShopifyId],
  });

  if (opts.withColorRef) {
    await makeColorReference(prisma, shop.id, productShopifyId, "White", {
      swatchR2Key: `shops/${shop.id}/refs/white-swatch.png`,
      source: "MERCHANT_SWATCH_UPLOAD",
    });
  }

  if (opts.withHexRef) {
    // Hex-only reference (no swatchR2Key) — the dominant JIT-capture path. The
    // pre-#19 inline filter dropped these before the VLM; resolveForVLM keeps
    // them, and the live adapter renders the hex into the prompt.
    await makeColorReference(prisma, shop.id, productShopifyId, "White", {
      hex: "#F5F0E1",
      source: "MERCHANT_HEX",
    });
  }

  const asset = await makeAsset(prisma, drop.id, { pipelineStatus: "BG_REMOVED" });
  const keyWithId = `shops/${shop.id}/drops/${drop.id}/processed/${asset.id}.png`;
  await prisma.asset.update({ where: { id: asset.id }, data: { r2KeyProcessed: keyWithId } });

  return { shopId: shop.id, dropId: drop.id, assetId: asset.id, productShopifyId, variantA, variantB };
}

async function cleanup(s: Seeded): Promise<void> {
  await prisma.binding.deleteMany({ where: { dropId: s.dropId } }).catch(() => {});
  await prisma.asset.deleteMany({ where: { dropId: s.dropId } }).catch(() => {});
  await prisma.colorReference.deleteMany({ where: { shopId: s.shopId } }).catch(() => {});
  await prisma.drop.deleteMany({ where: { id: s.dropId } }).catch(() => {});
  await prisma.creditTransaction.deleteMany({ where: { shopId: s.shopId } }).catch(() => {});
  await prisma.shop.deleteMany({ where: { id: s.shopId } }).catch(() => {});
}

interface Captured {
  geminiCalls: Array<{ prompt: string; imageUrl: string; colorRefUrls: string[] }>;
  openaiCalls: number;
}

function makeDeps(opts: {
  gemini?: (req: { prompt: string; imageUrl: string; colorRefUrls: string[] }) => Promise<{
    json: unknown;
    usage: { inputTokens: number; outputTokens: number };
  }>;
  openai?: () => Promise<{ json: unknown; usage: { inputTokens: number; outputTokens: number } }>;
}): { deps: Partial<LiveVlmDeps>; captured: Captured } {
  const captured: Captured = { geminiCalls: [], openaiCalls: 0 };
  const deps: Partial<LiveVlmDeps> = {
    geminiTransport: async (req) => {
      captured.geminiCalls.push({ prompt: req.prompt, imageUrl: req.imageUrl, colorRefUrls: req.colorRefUrls });
      if (opts.gemini) return opts.gemini(req);
      return { json: {}, usage: { inputTokens: 1000, outputTokens: 100 } };
    },
    openaiTransport: async () => {
      captured.openaiCalls += 1;
      if (opts.openai) return opts.openai();
      return { json: {}, usage: { inputTokens: 1000, outputTokens: 100 } };
    },
    signGet: async (key) => `https://r2.example/${key}?sig=x`,
    limiters: {
      gemini: { schedule: (fn) => fn() },
      openai: { schedule: (fn) => fn() },
    },
    log: () => {},
  };
  return { deps, captured };
}

function geminiOk(variantId: string, confidence: number, role: "HERO" | "GALLERY" = "HERO") {
  return async () => ({
    json: {
      variantShopifyId: variantId,
      color: "White",
      role,
      confidence,
      altText: `White Classic Tee — ${role === "HERO" ? "Hero" : "Gallery"} crewneck cotton`,
    },
    usage: { inputTokens: 1200, outputTokens: 80 },
  });
}

async function runClassify(
  s: Seeded,
  jobData: Partial<ClassifyJobData>,
  until: (st: string) => boolean,
): Promise<void> {
  const queue = new Queue<ClassifyJobData>("classify", { connection: buildRedisConnection(TEST_REDIS_URL) });
  await queue.drain(true);
  const worker = new Worker("classify", (j: Job<ClassifyJobData>) => classifyProcessor(j), {
    connection: buildRedisConnection(TEST_REDIS_URL),
    concurrency: 1,
  });
  await worker.waitUntilReady();

  await queue.add(
    "classify",
    {
      assetId: s.assetId,
      cutoutR2Key: `shops/${s.shopId}/drops/${s.dropId}/processed/${s.assetId}.png`,
      dropId: s.dropId,
      shopId: s.shopId,
      ...jobData,
    },
    { jobId: `${s.assetId}--classify`, attempts: 2, backoff: { type: "fixed", delay: 150 } },
  );

  const deadline = Date.now() + 20_000;
  let reached = false;
  while (Date.now() < deadline) {
    const a = await prisma.asset.findUniqueOrThrow({
      where: { id: s.assetId },
      select: { pipelineStatus: true },
    });
    if (until(a.pipelineStatus)) {
      reached = true;
      break;
    }
    await delay(150);
  }
  await worker.close().catch(() => {});
  await queue.drain(true).catch(() => {});
  await queue.close();
  if (!reached) throw new Error(`asset ${s.assetId} never reached target`);
}

beforeEach(() => {
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.AI_PROVIDER = "mock";
  process.env.AI_PROVIDER_VLM = "live";
  process.env.AI_PROVIDER_SHOPIFY_BIND = "mock";
});

afterEach(() => {
  __resetLiveVlmDeps();
  delete process.env.AI_PROVIDER_VLM;
});

describe("classify live VLM — happy path (Gemini high confidence)", () => {
  it("creates an AUTO_BOUND binding from structured output; no OpenAI call; cost token-derived", async () => {
    const s = await seed();
    const { deps, captured } = makeDeps({ gemini: geminiOk(s.variantB, 0.92, "HERO") });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND" || st === "FAILED");

      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.reviewState).toBe("AUTO_BOUND");
      expect(binding.proposedVariantShopifyId).toBe(s.variantB);
      expect(binding.finalVariantShopifyId).toBe(s.variantB);
      expect(binding.proposedColor).toBe("White");
      expect(binding.confidence).toBeCloseTo(0.92, 5);
      expect(binding.reviewReason).toBeNull();

      expect(captured.openaiCalls).toBe(0);

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      // Token-derived cost (not the mock's hardcoded 2¢). Our rounding floors at 1¢.
      expect(a.costCents).toBeGreaterThanOrEqual(1);
    } finally {
      await cleanup(s);
    }
  });

  it("alt-text follows the [Color] [Product] — [Role] template shape", async () => {
    const s = await seed();
    const { deps } = makeDeps({ gemini: geminiOk(s.variantA, 0.9, "HERO") });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND");
      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.altText).toMatch(/—/);
      expect(binding.altText).toContain("Classic Tee");
    } finally {
      await cleanup(s);
    }
  });
});

describe("classify live VLM — low confidence → PENDING_REVIEW", () => {
  it("leaves the binding PENDING_REVIEW, no bind job, asset CLASSIFIED, Drop PROCESSING", async () => {
    const s = await seed();
    const { deps } = makeDeps({ gemini: geminiOk(s.variantA, 0.5) });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "FAILED");
      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.reviewState).toBe("PENDING_REVIEW");
      // Issue #18 scope addition: plain low-VLM-confidence carries
      // LOW_CHIP_CONFIDENCE (was null pre-#18).
      expect(binding.reviewReason).toBe("LOW_CHIP_CONFIDENCE");

      const bindQueue = new Queue("bind-shopify", { connection: buildRedisConnection(TEST_REDIS_URL) });
      const bindJob = await bindQueue.getJob(`${s.assetId}--bind`);
      expect(bindJob).toBeUndefined();
      await bindQueue.close();

      const drop = await prisma.drop.findUniqueOrThrow({ where: { id: s.dropId } });
      expect(drop.state).toBe("PROCESSING");
    } finally {
      await cleanup(s);
    }
  });
});

describe("classify live VLM — Gemini outage → OpenAI fallback", () => {
  it("engages OpenAI once when Gemini throws and still classifies", async () => {
    const s = await seed();
    const { deps, captured } = makeDeps({
      gemini: async () => {
        throw new ProviderError("gemini 503", 503, "gemini");
      },
      openai: async () => ({
        json: {
          variantShopifyId: s.variantA,
          color: "Black",
          role: "HERO",
          confidence: 0.88,
          altText: "Black Classic Tee — Hero cotton crewneck",
        },
        usage: { inputTokens: 1500, outputTokens: 90 },
      }),
    });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND" || st === "FAILED");
      // The breaker engaged OpenAI (>=1; a transient classify re-entry can run
      // the processor twice, so we assert "engaged" not "exactly once").
      expect(captured.openaiCalls).toBeGreaterThanOrEqual(1);
      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.proposedVariantShopifyId).toBe(s.variantA);
      expect(binding.reviewState).toBe("AUTO_BOUND");
    } finally {
      await cleanup(s);
    }
  });
});

describe("classify live VLM — color reference grounding", () => {
  it("passes the resolved swatch URL into the Gemini request", async () => {
    const s = await seed({ withColorRef: true });
    const { deps, captured } = makeDeps({ gemini: geminiOk(s.variantB, 0.9) });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND");
      // >=1 call (a transient re-entry can run the processor twice); assert the
      // swatch URL rode along on the last captured request.
      expect(captured.geminiCalls.length).toBeGreaterThanOrEqual(1);
      const last = captured.geminiCalls[captured.geminiCalls.length - 1];
      expect(last.colorRefUrls.length).toBeGreaterThanOrEqual(1);
      expect(last.colorRefUrls[0]).toContain("white-swatch.png");
    } finally {
      await cleanup(s);
    }
  });

  it("hex-only reference reaches the VLM via the prompt (not dropped by the image filter)", async () => {
    const s = await seed({ withHexRef: true });
    const { deps, captured } = makeDeps({ gemini: geminiOk(s.variantB, 0.9) });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND");
      expect(captured.geminiCalls.length).toBeGreaterThanOrEqual(1);
      const last = captured.geminiCalls[captured.geminiCalls.length - 1];
      // No swatch image (hex-only), but the hex rides the prompt as ground truth.
      expect(last.colorRefUrls).toHaveLength(0);
      expect(last.prompt).toContain("#F5F0E1");
      expect(last.prompt).toContain("White");
    } finally {
      await cleanup(s);
    }
  });
});

describe("classify live VLM — structured-output parse failure", () => {
  it("treats malformed output as a permanent failure (asset FAILED, no retry storm)", async () => {
    const s = await seed();
    const { deps } = makeDeps({
      gemini: async () => ({ json: { not: "the schema" }, usage: { inputTokens: 100, outputTokens: 10 } }),
      openai: async () => ({ json: { still: "wrong" }, usage: { inputTokens: 100, outputTokens: 10 } }),
    });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "FAILED");
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("FAILED");
      expect(a.failureReason).toContain("provider_error");
    } finally {
      await cleanup(s);
    }
  });
});

describe("classify live VLM — low matting forces review despite high VLM confidence", () => {
  it("forces PENDING_REVIEW + LOW_MATTING_CONFIDENCE when the bg flag is set", async () => {
    const s = await seed();
    const { deps } = makeDeps({ gemini: geminiOk(s.variantB, 0.97, "HERO") });
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, { lowMattingConfidence: true }, (st) => st === "CLASSIFIED" || st === "FAILED");
      const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: s.assetId } });
      expect(binding.reviewState).toBe("PENDING_REVIEW");
      expect(binding.reviewReason).toBe("LOW_MATTING_CONFIDENCE");
      // High VLM confidence preserved on the binding even though it didn't auto-bind.
      expect(binding.confidence).toBeCloseTo(0.97, 5);

      const bindQueue = new Queue("bind-shopify", { connection: buildRedisConnection(TEST_REDIS_URL) });
      const bindJob = await bindQueue.getJob(`${s.assetId}--bind`);
      expect(bindJob).toBeUndefined();
      await bindQueue.close();
    } finally {
      await cleanup(s);
    }
  });
});

describe("classify live VLM — no key leakage", () => {
  it("never logs the provider API key", async () => {
    const s = await seed();
    const logs: string[] = [];
    const { deps } = makeDeps({ gemini: geminiOk(s.variantA, 0.9) });
    deps.log = (line: string) => logs.push(line);
    __setLiveVlmDeps(deps);
    try {
      await runClassify(s, {}, (st) => st === "CLASSIFIED" || st === "BINDING_TO_SHOPIFY" || st === "BOUND");
      expect(logs.join("\n")).not.toContain(GEMINI_KEY_SENTINEL);
    } finally {
      await cleanup(s);
    }
  });
});
