import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import type { AssetPipelineStatus } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import { buildRedisConnection, QUEUE_NAMES, closeAll } from "../queues/index";
import type {
  BgRemovalJobData,
  ClassifyJobData,
  BindShopifyJobData,
} from "../queues/index";
import { bgRemovalProcessor } from "../queues/bg-removal";
import { classifyProcessor } from "../queues/classify";
import { bindShopifyProcessor } from "../queues/bind-shopify";
import { makeShop, makeDrop } from "../../app/lib/test/factories";

// Issue #17 — retry policy + bind-shopify failure routing.
//
// Scope of this test file:
//   * bind-shopify 4xx → Binding routed to PENDING_REVIEW with failureReason
//     populated, Asset stays at BINDING_TO_SHOPIFY (non-terminal so the Drop
//     holds in PROCESSING), Drop does not auto-complete.
//   * bind-shopify MissingShopAuthError keeps existing behavior — Asset goes
//     FAILED with `needs_reauth`; the Binding is NOT moved to PENDING_REVIEW
//     because re-OAuth isn't a per-binding review decision.
//   * bind-shopify generic Error → Binding PENDING_REVIEW + failureReason.
//
// The bg-removal transient-retry and bg-removal permanent-4xx cases are
// already covered by the keystone tracer
// (`pipeline-tracer.integration.test.ts`), so this file deliberately does not
// duplicate them — the PR cites that overlap.

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

async function pollUntil<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (predicate(value)) return value;
    await delay(200);
  }
  throw new Error(`pollUntil timed out after ${timeoutMs}ms`);
}

async function setupPipelineEnv(): Promise<{
  shopId: string;
  dropId: string;
  productShopifyId: string;
  variantShopifyId: string;
  prisma: PrismaClient;
  originalRedisUrl: string | undefined;
  originalBindProvider: string | undefined;
}> {
  const originalRedisUrl = process.env.REDIS_URL;
  const originalBindProvider = process.env.AI_PROVIDER_SHOPIFY_BIND;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.AI_PROVIDER = "mock";
  // Project memory: integration tests MUST force the bind provider to mock,
  // otherwise a live .env leaks in and these tests hit Shopify for real.
  process.env.AI_PROVIDER_SHOPIFY_BIND = "mock";
  await closeAll();

  const prisma = new PrismaClient();
  const shop = await makeShop(prisma, {
    brandCanvasHex: "#4A90D9",
    subscriptionStatus: "ACTIVE",
    planTier: "STARTER",
    creditBalanceCache: 100,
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

  return {
    shopId: shop.id,
    dropId: drop.id,
    productShopifyId,
    variantShopifyId,
    prisma,
    originalRedisUrl,
    originalBindProvider,
  };
}

async function createAssetWithIdKey(
  prisma: PrismaClient,
  dropId: string,
  shopId: string,
  pipelineStatus: AssetPipelineStatus = "UPLOADED",
): Promise<string> {
  const tag = uniq();
  const asset = await prisma.asset.create({
    data: {
      dropId,
      r2KeyRaw: `shops/${shopId}/drops/${dropId}/raw/${tag}.jpg`,
      originalFilename: `${tag}.jpg`,
      sizeBytes: 524288,
      mimeType: "image/jpeg",
      pipelineStatus,
    },
  });
  const keyWithId = `shops/${shopId}/drops/${dropId}/raw/${asset.id}.jpg`;
  await prisma.asset.update({
    where: { id: asset.id },
    data: { r2KeyRaw: keyWithId },
  });
  return asset.id;
}

async function startWorkers(queues: Queue[], workers: Worker[]): Promise<void> {
  for (const name of QUEUE_NAMES) {
    const queue = new Queue(name, {
      connection: buildRedisConnection(TEST_REDIS_URL),
    });
    queues.push(queue);
    await queue.drain(true);
  }

  for (const name of QUEUE_NAMES) {
    let processor: (job: Job) => Promise<unknown>;
    if (name === "bg-removal") {
      processor = (j: Job<BgRemovalJobData>) => bgRemovalProcessor(j);
    } else if (name === "classify") {
      processor = (j: Job<ClassifyJobData>) => classifyProcessor(j);
    } else if (name === "bind-shopify") {
      processor = (j: Job<BindShopifyJobData>) => bindShopifyProcessor(j);
    } else {
      continue;
    }
    const w = new Worker(name, processor, {
      connection: buildRedisConnection(TEST_REDIS_URL),
      concurrency: 1,
    });
    await w.waitUntilReady();
    workers.push(w);
  }
}

async function cleanup(
  workers: Worker[],
  queues: Queue[],
  prisma: PrismaClient,
  dropId: string,
  shopId: string,
  originalRedisUrl: string | undefined,
  originalBindProvider: string | undefined,
): Promise<void> {
  for (const w of workers.reverse()) await w.close().catch(() => {});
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
  if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalRedisUrl;
  if (originalBindProvider === undefined) delete process.env.AI_PROVIDER_SHOPIFY_BIND;
  else process.env.AI_PROVIDER_SHOPIFY_BIND = originalBindProvider;
}

describe("retry-policy — bind-shopify 4xx routes Binding to PENDING_REVIEW", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let originalBindProvider: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;
    originalBindProvider = env.originalBindProvider;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);

    // Fault-inject: the mock bind adapter throws a 4xx-shaped error for this
    // asset's processedR2Key. bind-shopify is attempts=1, so this is the
    // single attempt the worker sees — "persistent 4xx" by definition.
    const { __setBindErrorFor } = await import(
      "../../app/lib/ai/mock/shopifyBind"
    );
    __setBindErrorFor(
      assetId,
      Object.assign(new Error("variant not found"), { statusCode: 404 }),
    );

    await startWorkers(queues, workers);
  });

  afterAll(() =>
    cleanup(
      workers,
      queues,
      prisma,
      dropId,
      shopId,
      originalRedisUrl,
      originalBindProvider,
    ),
  );

  it(
    "routes failed Binding to PENDING_REVIEW with failureReason; Asset stays BINDING_TO_SHOPIFY; Drop stays PROCESSING",
    async () => {
      const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<
        BgRemovalJobData
      >;
      await bgQueue.add("bg-removal", {
        assetId,
        sourceR2Key: "",
        dropId,
        shopId,
      });

      // Wait for the Binding to either complete normally (won't, since we
      // armed an error) or land at PENDING_REVIEW. We poll the Binding —
      // not the Asset — because the new behavior intentionally leaves the
      // Asset at BINDING_TO_SHOPIFY (non-terminal) so the Drop stays in
      // PROCESSING and the Review Queue (#18) can surface the Binding.
      const binding = await pollUntil(
        () =>
          prisma.binding.findUnique({
            where: { assetId },
            select: {
              reviewState: true,
              failureReason: true,
            },
          }),
        (b) => b !== null && b.reviewState === "PENDING_REVIEW",
        60_000,
      );

      expect(binding?.reviewState).toBe("PENDING_REVIEW");
      expect(binding?.failureReason).toBe("variant not found");

      const asset = await prisma.asset.findUniqueOrThrow({
        where: { id: assetId },
        select: { pipelineStatus: true, failureReason: true },
      });
      // Asset is NOT moved to FAILED — that would leak it out of the
      // Review-Queue loader filter. It stays at BINDING_TO_SHOPIFY, which
      // is non-terminal per `allAssetsTerminal`, so the Drop guard holds.
      expect(asset.pipelineStatus).toBe("BINDING_TO_SHOPIFY");
      expect(asset.failureReason).toBeNull();

      // Drop completion guard: a PENDING_REVIEW Binding fails
      // `hasNoPendingReviewBindings`; on top of that, a BINDING_TO_SHOPIFY
      // Asset fails `allAssetsTerminal`. Either guard alone would keep the
      // Drop in PROCESSING — both apply here.
      const drop = await prisma.drop.findUniqueOrThrow({
        where: { id: dropId },
        select: { state: true },
      });
      expect(drop.state).toBe("PROCESSING");
    },
    90_000,
  );
});

describe("retry-policy — bind-shopify MissingShopAuthError keeps existing FAILED routing", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let originalBindProvider: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;
    originalBindProvider = env.originalBindProvider;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);

    const { MissingShopAuthError } = await import(
      "../../app/lib/shopify-client"
    );
    const { __setBindErrorFor } = await import(
      "../../app/lib/ai/mock/shopifyBind"
    );
    __setBindErrorFor(
      assetId,
      new MissingShopAuthError(shopId, "token_expired"),
    );

    await startWorkers(queues, workers);
  });

  afterAll(() =>
    cleanup(
      workers,
      queues,
      prisma,
      dropId,
      shopId,
      originalRedisUrl,
      originalBindProvider,
    ),
  );

  it("marks Asset FAILED with needs_reauth; leaves Binding at AUTO_BOUND (not PENDING_REVIEW)", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<
      BgRemovalJobData
    >;
    await bgQueue.add("bg-removal", {
      assetId,
      sourceR2Key: "",
      dropId,
      shopId,
    });

    const asset = await pollUntil(
      () =>
        prisma.asset.findUniqueOrThrow({
          where: { id: assetId },
          select: { pipelineStatus: true, failureReason: true },
        }),
      (a) => a.pipelineStatus === "FAILED",
      60_000,
    );

    expect(asset.pipelineStatus).toBe("FAILED");
    expect(asset.failureReason).toBe("needs_reauth");

    // Re-OAuth is not a per-binding decision: leaving the Binding at
    // AUTO_BOUND (its classify-time default) keeps it out of the Review
    // Queue, which only surfaces PENDING_REVIEW.
    const binding = await prisma.binding.findUniqueOrThrow({
      where: { assetId },
      select: { reviewState: true, failureReason: true },
    });
    expect(binding.reviewState).toBe("AUTO_BOUND");
    expect(binding.failureReason).toBeNull();
  }, 90_000);
});

describe("retry-policy — bind-shopify generic Error routes to PENDING_REVIEW", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let originalBindProvider: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;
    originalBindProvider = env.originalBindProvider;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);

    // No statusCode — a generic Error from the bind adapter. Because
    // bind-shopify is attempts=1, any non-auth error is "exhausted" on the
    // first throw and must land the Binding in the Review Queue.
    const { __setBindErrorFor } = await import(
      "../../app/lib/ai/mock/shopifyBind"
    );
    __setBindErrorFor(assetId, new Error("upstream timeout"));

    await startWorkers(queues, workers);
  });

  afterAll(() =>
    cleanup(
      workers,
      queues,
      prisma,
      dropId,
      shopId,
      originalRedisUrl,
      originalBindProvider,
    ),
  );

  it("routes Binding to PENDING_REVIEW with the error message as failureReason", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<
      BgRemovalJobData
    >;
    await bgQueue.add("bg-removal", {
      assetId,
      sourceR2Key: "",
      dropId,
      shopId,
    });

    const binding = await pollUntil(
      () =>
        prisma.binding.findUnique({
          where: { assetId },
          select: { reviewState: true, failureReason: true },
        }),
      (b) => b !== null && b.reviewState === "PENDING_REVIEW",
      60_000,
    );

    expect(binding?.reviewState).toBe("PENDING_REVIEW");
    expect(binding?.failureReason).toBe("upstream timeout");
  }, 90_000);
});
