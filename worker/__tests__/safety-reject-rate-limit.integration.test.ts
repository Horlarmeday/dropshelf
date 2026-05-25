// Increment-on-reject (issue #54) — the bg-removal worker bumps the per-shop
// reject counter on the safety-reject path, and ONLY there.
//
// Real Postgres + real Redis (:6380), AI_PROVIDER=mock, the safety verdict
// forced via __setSafetyVerdictFor. We drive the real bgRemovalProcessor (never
// a mock of it) and assert the counter side-effect:
//   - a safety reject increments the shop's rolling reject counter by exactly 1
//   - a successful (allowed) upload does NOT increment it
//   - a reject on shop A does not touch shop B's counter
//
// The limiter's Redis client is injected (the :6380 test Redis) so the spec is
// self-contained and never touches the dev Redis regardless of REDIS_URL.

import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import { buildRedisConnection } from "../queues/index";
import type { BgRemovalJobData } from "../queues/index";
import { bgRemovalProcessor } from "../queues/bg-removal";
import { makeShop, makeDrop, makeAsset } from "../../app/lib/test/factories";
import {
  getRejectSignal,
  rollingKey,
  __setRedisForTests,
  __resetForTests,
} from "../../app/lib/rate-limit/rejectRateLimiter";
import {
  __setSafetyVerdictFor,
  __resetSafetyOverrides,
} from "../../app/lib/ai/mock/safety";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const prisma = new PrismaClient();
const limiterRedis = buildRedisConnection(TEST_REDIS_URL);

interface Seeded {
  shopId: string;
  dropId: string;
  assetId: string;
}

async function seed(): Promise<Seeded> {
  const shop = await makeShop(prisma, {
    subscriptionStatus: "ACTIVE",
    planTier: "STARTER",
    creditBalanceCache: 100,
    brandCanvasHex: "#FFFFFF",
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
  // Embed the asset id in r2KeyRaw so the mock safety adapter can match it.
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
  await limiterRedis.del(rollingKey(s.shopId)).catch(() => {});
}

// Run the bg-removal worker against a single asset until it reaches a terminal
// status, then tear the worker down.
async function runBgRemoval(
  s: Seeded,
  until: (status: string) => boolean,
  timeoutMs = 20_000,
): Promise<void> {
  const bgQueue = new Queue<BgRemovalJobData>("bg-removal", {
    connection: buildRedisConnection(TEST_REDIS_URL),
  });
  await bgQueue.drain(true);

  const worker = new Worker(
    "bg-removal",
    (j: Job<BgRemovalJobData>) => bgRemovalProcessor(j),
    { connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
  );
  await worker.waitUntilReady();

  await bgQueue.add(
    "bg-removal",
    { assetId: s.assetId, sourceR2Key: "", dropId: s.dropId, shopId: s.shopId },
    { jobId: `${s.assetId}--bg`, attempts: 1 },
  );

  const deadline = Date.now() + timeoutMs;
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
  await bgQueue.drain(true).catch(() => {});
  await bgQueue.close();

  if (!reached) {
    throw new Error(`asset ${s.assetId} never reached target within ${timeoutMs}ms`);
  }
}

beforeEach(() => {
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.AI_PROVIDER = "mock";
  process.env.AI_PROVIDER_SHOPIFY_BIND = "mock";
  // Inject the test Redis so the limiter (read by the worker) hits :6380.
  __setRedisForTests(limiterRedis);
  __resetSafetyOverrides();
});

afterEach(() => {
  __resetForTests();
  __resetSafetyOverrides();
});

afterAll(async () => {
  await prisma.$disconnect();
  await limiterRedis.quit();
});

describe("bg-removal worker — safety reject increments the per-shop reject counter (#54)", () => {
  it("increments the rolling reject counter by exactly 1 on a safety reject", async () => {
    const s = await seed();
    __setSafetyVerdictFor(s.assetId, { allowed: false, reason: "not_apparel", costCents: 0 });
    try {
      expect((await getRejectSignal(s.shopId)).rollingCount).toBe(0);

      await runBgRemoval(s, (st) => st === "REJECTED" || st === "BG_REMOVED" || st === "FAILED");

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).toBe("REJECTED");
      expect(a.failureReason).toBe("not_apparel");

      const signal = await getRejectSignal(s.shopId);
      expect(signal.rollingCount).toBe(1);
      expect(signal.dailyTotal).toBe(1);
    } finally {
      await cleanup(s);
    }
  });

  it("does NOT increment the counter on a successful (allowed) upload", async () => {
    const s = await seed();
    // No override → mock safety allows by default.
    try {
      await runBgRemoval(s, (st) => st === "BG_REMOVED" || st === "CLASSIFYING" || st === "FAILED");

      const a = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(a.pipelineStatus).not.toBe("REJECTED");

      const signal = await getRejectSignal(s.shopId);
      expect(signal.rollingCount).toBe(0);
    } finally {
      await cleanup(s);
    }
  });

  it("per-shop isolation: a reject on shop A leaves shop B's counter untouched", async () => {
    const a = await seed();
    const b = await seed();
    __setSafetyVerdictFor(a.assetId, { allowed: false, reason: "unsafe_content", costCents: 0 });
    try {
      await runBgRemoval(a, (st) => st === "REJECTED" || st === "FAILED");

      expect((await getRejectSignal(a.shopId)).rollingCount).toBe(1);
      expect((await getRejectSignal(b.shopId)).rollingCount).toBe(0);
    } finally {
      await cleanup(a);
      await cleanup(b);
    }
  });
});
