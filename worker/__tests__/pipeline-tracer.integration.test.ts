import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue, QueueEvents, Worker, type Job } from "bullmq";

import { buildRedisConnection, QUEUE_NAMES } from "../queues/index.js";
import type {
  BgRemovalJobData,
  ClassifyJobData,
  BindShopifyJobData,
} from "../queues/index.js";
import { bgRemovalProcessor } from "../queues/bg-removal.js";
import { classifyProcessor } from "../queues/classify.js";
import { bindShopifyProcessor } from "../queues/bind-shopify.js";
import { makeShop, makeDrop, makeAsset } from "../../app/lib/test/factories.js";

// Extended job data — the handler implementations will extend the official
// types in app/lib/queues.ts. Until then, the test passes the extra fields
// the handlers will consume (dropId, shopId) and the no-op processors ignore them.
interface PipelineBgRemovalJobData extends BgRemovalJobData {
  dropId?: string;
  shopId?: string;
}

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

function makePrefix(): string {
  return `dropshelf-test-${randomUUID()}`;
}

async function pollUntil(
  prisma: PrismaClient,
  assetId: string,
  predicate: (asset: Record<string, unknown>) => boolean,
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: assetId },
      select: {
        pipelineStatus: true,
        r2KeyProcessed: true,
        costCents: true,
        failureReason: true,
      },
    });
    if (predicate(asset as Record<string, unknown>)) return asset as Record<string, unknown>;
    await delay(200);
  }
  throw new Error(`Timed out waiting for asset ${assetId} after ${timeoutMs}ms`);
}

describe("pipeline tracer — happy path", () => {
  const prisma = new PrismaClient();
  const prefix = makePrefix();
  let shopId = "";
  let dropId = "";
  let assetId = "";
  let productShopifyId = "";
  let variantShopifyId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];

  beforeAll(async () => {
    process.env.AI_PROVIDER = "mock";

    const shop = await makeShop(prisma, {
      brandCanvasHex: "#4A90D9",
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      creditBalanceCache: 100,
    });
    shopId = shop.id;

    productShopifyId = "gid://shopify/Product/111111";
    variantShopifyId = "gid://shopify/ProductVariant/222222";

    const drop = await makeDrop(prisma, shopId, {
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
    dropId = drop.id;

    const asset = await makeAsset(prisma, dropId, {
      pipelineStatus: "UPLOADED",
      r2KeyRaw: `shops/${shopId}/drops/${dropId}/raw/test-photo.jpg`,
      originalFilename: "test-photo.jpg",
      sizeBytes: 524288,
      mimeType: "image/jpeg",
    });
    assetId = asset.id;

    for (const name of QUEUE_NAMES) {
      const queue = new Queue(name, {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      queues.push(queue);
      await queue.drain(true);
    }

    const bgWorker = new Worker(
      "bg-removal",
      (job: Job<BgRemovalJobData>) => bgRemovalProcessor(job),
      { prefix, connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
    );
    await bgWorker.waitUntilReady();
    workers.push(bgWorker);

    const classifyWorker = new Worker(
      "classify",
      (job: Job<ClassifyJobData>) => classifyProcessor(job),
      { prefix, connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
    );
    await classifyWorker.waitUntilReady();
    workers.push(classifyWorker);

    const bindWorker = new Worker(
      "bind-shopify",
      (job: Job<BindShopifyJobData>) => bindShopifyProcessor(job),
      { prefix, connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
    );
    await bindWorker.waitUntilReady();
    workers.push(bindWorker);
  });

  afterAll(async () => {
    for (const w of workers.reverse()) {
      await w.close().catch(() => {});
    }
    for (const q of queues.reverse()) {
      await q.drain(true).catch(() => {});
      await q.close().catch(() => {});
    }
    await prisma.binding.deleteMany({ where: { dropId } }).catch(() => {});
    await prisma.asset.deleteMany({ where: { dropId } }).catch(() => {});
    await prisma.drop.deleteMany({ where: { id: dropId } }).catch(() => {});
    await prisma.creditTransaction.deleteMany({ where: { shopId } }).catch(() => {});
    await prisma.shop.deleteMany({ where: { id: shopId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it("walks an asset from UPLOADED to BOUND end-to-end with mocked AI", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<PipelineBgRemovalJobData>;
    const bgEvents = new QueueEvents("bg-removal", {
      prefix,
      connection: buildRedisConnection(TEST_REDIS_URL),
    });
    await bgEvents.waitUntilReady();

    await bgQueue.add("bg-removal", {
      assetId,
      sourceR2Key: `shops/${shopId}/drops/${dropId}/raw/test-photo.jpg`,
      dropId,
      shopId,
    } as PipelineBgRemovalJobData);

    const finalAsset = await pollUntil(
      prisma,
      assetId,
      (a) => a.pipelineStatus === "BOUND",
      30_000,
    );

    expect(finalAsset.pipelineStatus).toBe("BOUND");
    expect(finalAsset.r2KeyProcessed).toBeTruthy();
    expect((finalAsset as { costCents: number }).costCents).toBeGreaterThan(0);

    const binding = await prisma.binding.findUniqueOrThrow({
      where: { assetId },
    });
    expect(binding.reviewState).toBe("AUTO_BOUND");
    expect(binding.proposedProductShopifyId).toBe(productShopifyId);
    expect(binding.proposedVariantShopifyId).toBe(variantShopifyId);
    expect(binding.finalProductShopifyId).toBe(productShopifyId);
    expect(binding.finalVariantShopifyId).toBe(variantShopifyId);
    expect(binding.shopifyMediaId).toMatch(/^gid:\/\/shopify\/MediaImage\/mock-/);

    const creditTxs = await prisma.creditTransaction.findMany({
      where: { shopId },
    });
    const debitTxs = creditTxs.filter((tx) => tx.reason === "BG_REMOVAL_DEBIT");
    expect(debitTxs).toHaveLength(1);
    expect(debitTxs[0].delta).toBe(-1);
    expect(debitTxs[0].assetId).toBe(assetId);
    expect(debitTxs[0].dropId).toBe(dropId);

    const drop = await prisma.drop.findUniqueOrThrow({
      where: { id: dropId },
    });
    expect(drop.state).toBe("COMPLETED");

    await bgEvents.close();
  });
});
