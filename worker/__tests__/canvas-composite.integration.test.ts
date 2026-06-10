// Brand Canvas composite coverage (issue #21).
//
// The composite worker is ALREADY implemented (bg-removal.ts resolves the
// shop's canvas → BrandCanvas, bgRemoval.ts composites the matted cutout onto
// it via the SharpSurface seam). bg-removal.integration.test.ts already asserts
// the TEXTURE path signs the canvas image key (`signGet(canvasKey)`). What it
// does NOT assert — because its fake `compositeOnCanvas` discards its canvas
// argument — is the *value* of the canvas actually handed to the composite:
//   - hex canvas  → { kind: "hex", hex: <the shop's configured hex> }
//   - texture     → { kind: "image", imageUrl: <signed url of the R2 key> }
//   - null fields → { kind: "hex", hex: "#FFFFFF" }  (the worker default)
//
// This file closes that gap by injecting a `compositeOnCanvas` fake that
// CAPTURES the canvas argument, then driving the real bg-removal worker (real
// Postgres + BullMQ) for three shop configs. No production change — this is
// verify-not-rebuild. Named `*.integration.test.ts` (not the issue's bare
// `canvas-composite.test.ts`) so it matches the integration config's include
// glob and actually runs.
//
// Run with AI_PROVIDER=mock, AI_PROVIDER_SHOPIFY_BIND=mock,
// AI_PROVIDER_BG_REMOVAL=live (per project memory: bind=live breaks integration
// tests; bg-removal=live is the seam under test).

import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import { buildRedisConnection } from "../queues/index";
import type { BgRemovalJobData } from "../queues/index";
import { bgRemovalProcessor } from "../queues/bg-removal";
import { makeShop, makeDrop, makeAsset } from "../../app/lib/test/factories";
import {
  __setLiveBgRemovalDeps,
  __resetLiveBgRemovalDeps,
  type LiveBgRemovalDeps,
  type SharpSurface,
} from "../../app/lib/ai/live/bgRemoval";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const FAKE_R2_BUCKET = "dropshelf-test-bucket";
const FAKE_R2_HOST = "https://acct.r2.cloudflarestorage.com";

const prisma = new PrismaClient();
let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

// A cutout whose first/last byte encodes a healthy (non-degenerate, high-
// confidence) alpha coverage so the pipeline composites and reaches BG_REMOVED
// without a Photoroom fallback or a review detour.
function healthyCutout(): Uint8Array {
  return Uint8Array.from([...Buffer.from("cut:55:"), 55]);
}

type CapturedCanvas =
  | { kind: "hex"; hex: string }
  | { kind: "image"; imageUrl: string };

interface Seeded {
  shopId: string;
  dropId: string;
  assetId: string;
}

async function seed(
  canvas: { brandCanvasHex?: string | null; brandCanvasR2Key?: string | null },
): Promise<Seeded> {
  const shop = await makeShop(prisma, {
    subscriptionStatus: "ACTIVE",
    planTier: "STARTER",
    creditBalanceCache: 100,
    brandCanvasHex: canvas.brandCanvasHex ?? null,
    brandCanvasR2Key: canvas.brandCanvasR2Key ?? null,
  });
  await prisma.creditTransaction.create({
    data: { shopId: shop.id, delta: 100, reason: "WELCOME_GRANT" },
  });
  const drop = await makeDrop(prisma, shop.id, {
    state: "PROCESSING",
    variantSnapshot: [],
    scopedProductIds: [],
  });
  const asset = await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });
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

// Deps that capture the canvas argument handed to compositeOnCanvas, with a
// fake sharp that reports a healthy coverage and a signGet that mirrors the
// production path-style URL shape (so the texture case asserts the SIGNED url).
function makeCapturingDeps(): {
  deps: Partial<LiveBgRemovalDeps>;
  captured: { canvases: CapturedCanvas[]; signGetKeys: string[] };
} {
  const captured: { canvases: CapturedCanvas[]; signGetKeys: string[] } = {
    canvases: [],
    signGetKeys: [],
  };
  const sharp: SharpSurface = {
    alphaCoverageFraction: async (bytes) => bytes[bytes.length - 1] / 100,
    compositeOnCanvas: async (_cutout, canvas) => {
      captured.canvases.push(canvas);
      return Buffer.from("composited-png");
    },
  };
  const deps: Partial<LiveBgRemovalDeps> = {
    mattingTransport: async () => ({ cutoutBytes: healthyCutout(), costCents: 4 }),
    photoroomTransport: async () => ({ cutoutBytes: healthyCutout(), costCents: 6 }),
    sharp,
    putObject: async () => {},
    signGet: async (key) => {
      captured.signGetKeys.push(key);
      return `${FAKE_R2_HOST}/${FAKE_R2_BUCKET}/${key}?sig=x`;
    },
    limiters: {
      falai: { schedule: (fn) => fn() },
      photoroom: { schedule: (fn) => fn() },
    },
    log: () => {},
  };
  return { deps, captured };
}

async function runBgRemoval(s: Seeded): Promise<void> {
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

  await bgQueue.add(
    "bg-removal",
    { assetId: s.assetId, sourceR2Key: "", dropId: s.dropId, shopId: s.shopId },
    { jobId: `${s.assetId}--bg`, attempts: 1 },
  );

  const deadline = Date.now() + 20_000;
  let reached = false;
  while (Date.now() < deadline) {
    const a = await prisma.asset.findUniqueOrThrow({
      where: { id: s.assetId },
      select: { pipelineStatus: true },
    });
    if (["BG_REMOVED", "CLASSIFIED", "FAILED"].includes(a.pipelineStatus)) {
      reached = true;
      break;
    }
    await delay(150);
  }

  await bgWorker.close().catch(() => {});
  await bgQueue.drain(true).catch(() => {});
  await bgQueue.close();
  if (!reached) throw new Error(`asset ${s.assetId} never finished bg-removal`);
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

describe("brand-canvas composite — canvas argument reaching the composite (#21)", () => {
  it("hex canvas: composites onto the shop's configured hex", async () => {
    const s = await seed({ brandCanvasHex: "#123456" });
    const { deps, captured } = makeCapturingDeps();
    __setLiveBgRemovalDeps(deps);
    try {
      await runBgRemoval(s);
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).not.toBe("FAILED");
      expect(captured.canvases).toHaveLength(1);
      expect(captured.canvases[0]).toEqual({ kind: "hex", hex: "#123456" });
    } finally {
      await cleanup(s);
    }
  });

  it("texture canvas: composites onto the signed URL of the configured R2 key", async () => {
    const canvasKey = `shops/${uniq()}/brand-canvas/abc123def456.png`;
    const s = await seed({ brandCanvasR2Key: canvasKey });
    const { deps, captured } = makeCapturingDeps();
    __setLiveBgRemovalDeps(deps);
    try {
      await runBgRemoval(s);
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).not.toBe("FAILED");
      expect(captured.canvases).toHaveLength(1);
      const canvas = captured.canvases[0];
      expect(canvas.kind).toBe("image");
      if (canvas.kind === "image") {
        // The composite must receive the SIGNED url of the canvas key (the
        // adapter signs canvas.imageR2Key before handing it to sharp).
        expect(canvas.imageUrl).toContain(canvasKey);
        expect(captured.signGetKeys).toContain(canvasKey);
      }
    } finally {
      await cleanup(s);
    }
  });

  it("null canvas fields: worker resolves to the #FFFFFF default", async () => {
    const s = await seed({ brandCanvasHex: null, brandCanvasR2Key: null });
    const { deps, captured } = makeCapturingDeps();
    __setLiveBgRemovalDeps(deps);
    try {
      await runBgRemoval(s);
      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).not.toBe("FAILED");
      expect(captured.canvases).toHaveLength(1);
      expect(captured.canvases[0]).toEqual({ kind: "hex", hex: "#FFFFFF" });
    } finally {
      await cleanup(s);
    }
  });
});
