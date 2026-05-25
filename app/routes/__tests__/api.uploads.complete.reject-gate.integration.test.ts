// The reject-rate gate (issue #54) on POST /app/api/uploads/:assetId/complete.
//
// Once a shop has exceeded REJECT_RATE_LIMIT safety rejects in the window, the
// upload entry point blocks further uploads for that shop — returning 429 with
// the friendly microcopy, charging nothing, enqueuing nothing — until the
// window rolls.
//
// Real Postgres, real Redis. The reject counter is incremented by the WORKER
// (#15's safety-reject branch), asynchronously, so this spec pre-seeds the
// counter directly via the limiter (simulating "the worker has already rejected
// N of this shop's uploads") and then drives the synchronous route. The
// limiter's Redis is injected at the :6380 test Redis so we never write counter
// keys into the dev Redis; BullMQ job-counting uses buildRedisConnection() as
// the existing #12 complete spec does.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue } from "bullmq";

import { makeAsset, makeDrop, makeShop } from "../../lib/test/factories";
import { buildRedisConnection, BG_REMOVAL_QUEUE } from "../../lib/queues";
import {
  recordReject,
  isBlocked,
  rollingKey,
  REJECT_RATE_LIMIT,
  __setRedisForTests,
  __resetForTests,
} from "../../lib/rate-limit/rejectRateLimiter";

const authenticateAdmin = vi.hoisted(() => vi.fn());

vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});
const limiterRedis = buildRedisConnection(TEST_REDIS_URL);

function postJson(assetId: string, body: unknown = {}): Request {
  return new Request(
    `https://example.myshopify.com/app/api/uploads/${assetId}/complete`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

async function countJobs(queueName: string): Promise<number> {
  const queue = new Queue(queueName, { connection: buildRedisConnection() });
  try {
    return await queue.count();
  } finally {
    await queue.close();
  }
}

async function drainQueue(queueName: string): Promise<void> {
  const queue = new Queue(queueName, { connection: buildRedisConnection() });
  try {
    await queue.drain();
  } finally {
    await queue.close();
  }
}

async function callComplete(assetId: string, shopDomain: string): Promise<Response> {
  authenticateAdmin.mockResolvedValueOnce({ session: { shop: shopDomain } });
  const { action } = await import("../app.api.uploads.$assetId.complete");
  return action({
    request: postJson(assetId),
    params: { assetId },
    context: {},
  } as unknown as Parameters<typeof action>[0]);
}

async function setup(assetOverrides: Record<string, unknown> = {}) {
  const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
  const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
  const asset = await makeAsset(prisma, drop.id, {
    pipelineStatus: "PENDING_UPLOAD",
    ...assetOverrides,
  });
  return { shop, drop, asset };
}

describe("POST /app/api/uploads/:assetId/complete — reject-rate gate (#54)", () => {
  beforeAll(async () => {
    await prisma.$connect();
    await drainQueue(BG_REMOVAL_QUEUE);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await limiterRedis.quit();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "AuditLog", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    await drainQueue(BG_REMOVAL_QUEUE);
    authenticateAdmin.mockReset();
    // Route the limiter at the test Redis for the duration of the spec.
    __setRedisForTests(limiterRedis);
  });

  it("blocks with 429 + friendly body once the shop exceeds the reject limit; no job, no debit", async () => {
    const { shop, asset } = await setup();

    // Simulate the worker having already rejected (limit + 1) of this shop's
    // uploads → the shop has exceeded the limit.
    for (let i = 0; i <= REJECT_RATE_LIMIT; i += 1) {
      await recordReject(shop.id);
    }
    expect(await isBlocked(shop.id)).toBe(true);

    const res = await callComplete(asset.id, shop.shopifyDomain);

    expect(res.status).toBe(429);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("reject_rate_limited");
    expect(typeof body.message).toBe("string");
    expect(body.message.length).toBeGreaterThan(0);

    // Asset must NOT have transitioned (stays PENDING_UPLOAD so a later retry,
    // after the window rolls, can complete it).
    const reloaded = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(reloaded.pipelineStatus).toBe("PENDING_UPLOAD");

    // No bg-removal job enqueued.
    expect(await countJobs(BG_REMOVAL_QUEUE)).toBe(0);

    // #15 no-charge invariant: no debit for the blocked attempt.
    const debits = await prisma.creditTransaction.findMany({
      where: { shopId: shop.id, reason: "BG_REMOVAL_DEBIT" },
    });
    expect(debits).toHaveLength(0);

    await limiterRedis.del(rollingKey(shop.id));
  });

  it("a shop under the threshold completes normally: 200, job enqueued, not blocked", async () => {
    const { shop, asset } = await setup();

    // A handful of rejects, well under the limit.
    for (let i = 0; i < 3; i += 1) {
      await recordReject(shop.id);
    }
    expect(await isBlocked(shop.id)).toBe(false);

    const res = await callComplete(asset.id, shop.shopifyDomain);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { pipelineStatus: string };
    expect(body.pipelineStatus).toBe("UPLOADED");

    const reloaded = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(reloaded.pipelineStatus).toBe("UPLOADED");

    expect(await countJobs(BG_REMOVAL_QUEUE)).toBe(1);

    await limiterRedis.del(rollingKey(shop.id));
  });

  it("window roll: after the counter key expires, the same shop's complete is accepted again", async () => {
    const { shop, asset } = await setup();

    for (let i = 0; i <= REJECT_RATE_LIMIT; i += 1) {
      await recordReject(shop.id);
    }
    // Blocked first.
    const blocked = await callComplete(asset.id, shop.shopifyDomain);
    expect(blocked.status).toBe(429);

    // Window rolls (expire the key), then the same asset's complete succeeds.
    await limiterRedis.del(rollingKey(shop.id));
    expect(await isBlocked(shop.id)).toBe(false);

    const accepted = await callComplete(asset.id, shop.shopifyDomain);
    expect(accepted.status).toBe(200);
    const body = (await accepted.json()) as { pipelineStatus: string };
    expect(body.pipelineStatus).toBe("UPLOADED");
    expect(await countJobs(BG_REMOVAL_QUEUE)).toBe(1);
  });

  it("per-shop isolation: shop A blocked does not block shop B", async () => {
    const a = await setup();
    const b = await setup();

    for (let i = 0; i <= REJECT_RATE_LIMIT; i += 1) {
      await recordReject(a.shop.id);
    }

    const resA = await callComplete(a.asset.id, a.shop.shopifyDomain);
    expect(resA.status).toBe(429);

    const resB = await callComplete(b.asset.id, b.shop.shopifyDomain);
    expect(resB.status).toBe(200);
    expect(await countJobs(BG_REMOVAL_QUEUE)).toBe(1);

    await limiterRedis.del(rollingKey(a.shop.id));
  });
});
