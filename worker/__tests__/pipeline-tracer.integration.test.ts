import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import type { AssetPipelineStatus } from "@prisma/client";
import { Queue, QueueEvents, Worker, type Job } from "bullmq";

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

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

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

async function setupPipelineEnv(): Promise<{
  shopId: string;
  dropId: string;
  productShopifyId: string;
  variantShopifyId: string;
  prisma: PrismaClient;
  originalRedisUrl: string | undefined;
}> {
  const originalRedisUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.AI_PROVIDER = "mock";
  await closeAll();

  const prisma = new PrismaClient();
  const shop = await makeShop(prisma, {
    brandCanvasHex: "#4A90D9",
    subscriptionStatus: "ACTIVE",
    planTier: "STARTER",
    creditBalanceCache: 100,
  });

  // Seed credit transaction so the balance cache matches ledger truth.
  await prisma.creditTransaction.create({
    data: { shopId: shop.id, delta: 100, reason: "WELCOME_GRANT" },
  });

  const productShopifyId = `gid://shopify/Product/${uniq()}`;
  const variantShopifyId = `gid://shopify/ProductVariant/${uniq()}`;
  const drop = await makeDrop(prisma, shop.id, {
    state: "PROCESSING",
    variantSnapshot: [
      { productId: productShopifyId, variantId: variantShopifyId, productTitle: "Classic Tee", color: "Heather Grey", size: "M", position: 1 },
    ],
    scopedProductIds: [productShopifyId],
  });

  return { shopId: shop.id, dropId: drop.id, productShopifyId, variantShopifyId, prisma, originalRedisUrl };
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
  // Override r2KeyRaw to contain the asset ID so mock adapters can match.
  const keyWithId = `shops/${shopId}/drops/${dropId}/raw/${asset.id}.jpg`;
  await prisma.asset.update({ where: { id: asset.id }, data: { r2KeyRaw: keyWithId } });
  return asset.id;
}

async function startWorkers(queues: Queue[], workers: Worker[]): Promise<void> {
  for (const name of QUEUE_NAMES) {
    const queue = new Queue(name, { connection: buildRedisConnection(TEST_REDIS_URL) });
    queues.push(queue);
    await queue.drain(true);
  }

  for (const name of QUEUE_NAMES) {
    let processor: (job: Job) => Promise<unknown>;
    if (name === "bg-removal") processor = (j: Job<BgRemovalJobData>) => bgRemovalProcessor(j);
    else if (name === "classify") processor = (j: Job<ClassifyJobData>) => classifyProcessor(j);
    else if (name === "bind-shopify") processor = (j: Job<BindShopifyJobData>) => bindShopifyProcessor(j);
    else continue;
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
): Promise<void> {
  for (const w of workers.reverse()) await w.close().catch(() => {});
  for (const q of queues.reverse()) { await q.drain(true).catch(() => {}); await q.close().catch(() => {}); }
  await prisma.binding.deleteMany({ where: { dropId } }).catch(() => {});
  await prisma.asset.deleteMany({ where: { dropId } }).catch(() => {});
  await prisma.drop.deleteMany({ where: { id: dropId } }).catch(() => {});
  await prisma.creditTransaction.deleteMany({ where: { shopId } }).catch(() => {});
  await prisma.shop.deleteMany({ where: { id: shopId } }).catch(() => {});
  await prisma.$disconnect();
  if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalRedisUrl;
}

let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

describe("pipeline tracer — happy path", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  let productShopifyId = "";
  let variantShopifyId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    productShopifyId = env.productShopifyId;
    variantShopifyId = env.variantShopifyId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);
    await startWorkers(queues, workers);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("walks an asset from UPLOADED to BOUND end-to-end with mocked AI", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    const bgEvents = new QueueEvents("bg-removal", {
      connection: buildRedisConnection(TEST_REDIS_URL),
    });
    await bgEvents.waitUntilReady();

    await bgQueue.add("bg-removal", { assetId, sourceR2Key: "", dropId, shopId });

    const finalAsset = await pollUntil(prisma, assetId, (a) => a.pipelineStatus === "BOUND", 30_000);
    expect(finalAsset.pipelineStatus).toBe("BOUND");
    expect(finalAsset.r2KeyProcessed).toBeTruthy();
    expect((finalAsset as { costCents: number }).costCents).toBeGreaterThan(0);

    const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId } });
    expect(binding.reviewState).toBe("AUTO_BOUND");
    expect(binding.proposedProductShopifyId).toBe(productShopifyId);
    expect(binding.proposedVariantShopifyId).toBe(variantShopifyId);
    expect(binding.finalProductShopifyId).toBe(productShopifyId);
    expect(binding.finalVariantShopifyId).toBe(variantShopifyId);
    expect(binding.shopifyMediaId).toMatch(/^gid:\/\/shopify\/MediaImage\/mock-/);

    const creditTxs = await prisma.creditTransaction.findMany({ where: { shopId } });
    const debitTxs = creditTxs.filter((tx) => tx.reason === "BG_REMOVAL_DEBIT");
    expect(debitTxs).toHaveLength(1);
    expect(debitTxs[0].delta).toBe(-1);
    expect(debitTxs[0].assetId).toBe(assetId);
    expect(debitTxs[0].dropId).toBe(dropId);

    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId } });
    expect(drop.state).toBe("COMPLETED");

    // Full-pipeline landing (issue #20 AC): a completed run feeds the Post-Drop
    // Summary with correct counts. The merchant who finishes a pipeline lands
    // on /summary; assert the aggregation behind it is right.
    const { aggregateDropSummary, computeDropSummary } = await import(
      "../../app/lib/drops"
    );
    const summary = computeDropSummary(
      await aggregateDropSummary(prisma, dropId),
    );
    expect(summary.photosProcessed).toBe(1); // the single BOUND asset
    expect(summary.productsUpdated).toBe(1); // one product
    expect(summary.creditsUsed).toBe(1); // one BG_REMOVAL_DEBIT (-1)
    expect(summary.timeSavedMinutes).toBe(1.25); // 1 photo × 1.25
    // variantsBound counts HERO bindings only; the mock VLM derives the role
    // from an assetId hash, so assert against the binding's actual finalRole.
    expect(summary.variantsBound).toBe(binding.finalRole === "HERO" ? 1 : 0);

    await bgEvents.close();
  });
});

describe("pipeline tracer — low-confidence VLM", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);

    const { __setVlmResponseFor } = await import("../../app/lib/ai/mock/vlm");
    __setVlmResponseFor(assetId, { confidence: 0.5 });

    await startWorkers(queues, workers);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("leaves the binding at PENDING_REVIEW and does not enqueue bind-shopify", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    await bgQueue.add("bg-removal", { assetId, sourceR2Key: "", dropId, shopId });

    const finalAsset = await pollUntil(prisma, assetId, (a) => a.pipelineStatus === "CLASSIFIED", 30_000);
    expect(finalAsset.pipelineStatus).toBe("CLASSIFIED");

    const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId } });
    expect(binding.reviewState).toBe("PENDING_REVIEW");
    // Issue #18 scope addition: a plain low-VLM-confidence review carries
    // LOW_CHIP_CONFIDENCE so the Review Queue UI can tell the merchant to
    // look at the proposed chips (vs LOW_MATTING_CONFIDENCE → look at the
    // cutout).
    expect(binding.reviewReason).toBe("LOW_CHIP_CONFIDENCE");

    const bindQueue = queues.find((q) => q.name === "bind-shopify") as Queue<BindShopifyJobData>;
    const bindJob = await bindQueue.getJob(`${assetId}--bind`);
    expect(bindJob).toBeUndefined();

    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId } });
    expect(drop.state).toBe("PROCESSING");
  });
});

describe("pipeline tracer — transient 5xx from BG-removal retries successfully", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);

    const { __setBgRemovalErrorFor } = await import("../../app/lib/ai/mock/bgRemoval");
    __setBgRemovalErrorFor(assetId, Object.assign(new Error("Service Unavailable"), { statusCode: 503 }), 1);

    await startWorkers(queues, workers);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("retries the BG-removal on 5xx and debits exactly once", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    await bgQueue.add("bg-removal", { assetId, sourceR2Key: "", dropId, shopId }, {
      attempts: 3,
      backoff: { type: "exponential", delay: 200 },
    });

    await pollUntil(prisma, assetId, (a) => a.pipelineStatus === "BOUND", 60_000);

    const debitTxs = await prisma.creditTransaction.findMany({
      where: { shopId, reason: "BG_REMOVAL_DEBIT", assetId },
    });
    expect(debitTxs).toHaveLength(1);
  });
});

describe("pipeline tracer — persistent 4xx from BG-removal", () => {
  let shopId = "";
  let dropId = "";
  let failedAssetId = "";
  let goodAssetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;

    failedAssetId = await createAssetWithIdKey(prisma, dropId, shopId);
    goodAssetId = await createAssetWithIdKey(prisma, dropId, shopId);

    const { __setBgRemovalErrorFor } = await import("../../app/lib/ai/mock/bgRemoval");
    __setBgRemovalErrorFor(failedAssetId, Object.assign(new Error("Invalid Input"), { statusCode: 400 }), Number.POSITIVE_INFINITY);

    await startWorkers(queues, workers);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("transitions bad asset to FAILED with no debit, good asset to BOUND, Drop to COMPLETED", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    await bgQueue.add("bg-removal", { assetId: failedAssetId, sourceR2Key: "", dropId, shopId });
    await bgQueue.add("bg-removal", { assetId: goodAssetId, sourceR2Key: "", dropId, shopId });

    const badFinal = await pollUntil(prisma, failedAssetId, (a) => a.pipelineStatus === "FAILED", 30_000);
    expect(badFinal.pipelineStatus).toBe("FAILED");
    expect(badFinal.failureReason).toBeTruthy();

    const goodFinal = await pollUntil(prisma, goodAssetId, (a) => a.pipelineStatus === "BOUND", 30_000);
    expect(goodFinal.pipelineStatus).toBe("BOUND");

    const failedDebits = await prisma.creditTransaction.findMany({
      where: { shopId, reason: "BG_REMOVAL_DEBIT", assetId: failedAssetId },
    });
    expect(failedDebits).toHaveLength(0);

    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId } });
    expect(drop.state).toBe("COMPLETED");
  });
});

describe("pipeline tracer — safety classifier rejects non-apparel", () => {
  let shopId = "";
  let dropId = "";
  let assetId = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;

    assetId = await createAssetWithIdKey(prisma, dropId, shopId);

    const { __setSafetyVerdictFor } = await import("../../app/lib/ai/mock/safety");
    __setSafetyVerdictFor(assetId, { allowed: false, reason: "not_apparel", costCents: 0 });

    // Only bg-removal worker needed.
    const bgQueue = new Queue("bg-removal", { connection: buildRedisConnection(TEST_REDIS_URL) });
    queues.push(bgQueue);
    await bgQueue.drain(true);

    const w = new Worker("bg-removal", (j: Job<BgRemovalJobData>) => bgRemovalProcessor(j), {
      connection: buildRedisConnection(TEST_REDIS_URL),
      concurrency: 1,
    });
    await w.waitUntilReady();
    workers.push(w);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("rejects the asset before BG removal, with no debit and zero cost", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    await bgQueue.add("bg-removal", { assetId, sourceR2Key: "", dropId, shopId });

    const rejected = await pollUntil(prisma, assetId, (a) => a.pipelineStatus === "REJECTED", 15_000);
    expect(rejected.pipelineStatus).toBe("REJECTED");
    expect(rejected.failureReason).toBe("not_apparel");
    expect((rejected as { costCents: number }).costCents).toBe(0);

    const debits = await prisma.creditTransaction.findMany({ where: { shopId, reason: "BG_REMOVAL_DEBIT" } });
    expect(debits).toHaveLength(0);

    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId } });
    expect(drop.state).toBe("COMPLETED");
  });
});

describe("pipeline tracer — cap-exceeded mid-Drop", () => {
  let shopId = "";
  let dropId = "";
  let asset1Id = "";
  let asset2Id = "";
  let asset3Id = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    originalRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = TEST_REDIS_URL;
    process.env.AI_PROVIDER = "mock";
    await closeAll();

    prisma = new PrismaClient();
    const shop = await makeShop(prisma, {
      brandCanvasHex: "#4A90D9",
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      creditBalanceCache: 1,
    });
    shopId = shop.id;

    // Seed matching credit transaction so cache matches ledger truth.
    await prisma.creditTransaction.create({
      data: { shopId, delta: 1, reason: "WELCOME_GRANT" },
    });

    const pId = `gid://shopify/Product/${uniq()}`;
    const vId = `gid://shopify/ProductVariant/${uniq()}`;
    const drop = await makeDrop(prisma, shopId, {
      state: "PROCESSING",
      variantSnapshot: [{ productId: pId, variantId: vId, productTitle: "Tee", color: "Red", size: "M", position: 1 }],
      scopedProductIds: [pId],
    });
    dropId = drop.id;

    asset1Id = await createAssetWithIdKey(prisma, dropId, shopId);
    asset2Id = await createAssetWithIdKey(prisma, dropId, shopId);
    asset3Id = await createAssetWithIdKey(prisma, dropId, shopId);

    await startWorkers(queues, workers);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("first asset succeeds, subsequent assets fail with cap_exceeded", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    await Promise.all([
      bgQueue.add("bg-removal", { assetId: asset1Id, sourceR2Key: "", dropId, shopId }),
      bgQueue.add("bg-removal", { assetId: asset2Id, sourceR2Key: "", dropId, shopId }),
      bgQueue.add("bg-removal", { assetId: asset3Id, sourceR2Key: "", dropId, shopId }),
    ]);

    const a1 = await pollUntil(prisma, asset1Id, (a) => a.pipelineStatus === "BOUND", 60_000);
    expect(a1.pipelineStatus).toBe("BOUND");

    const a2 = await pollUntil(prisma, asset2Id, (a) => a.pipelineStatus === "FAILED", 60_000);
    expect(a2.pipelineStatus).toBe("FAILED");
    expect(a2.failureReason).toBe("cap_exceeded");

    const a3 = await pollUntil(prisma, asset3Id, (a) => a.pipelineStatus === "FAILED", 60_000);
    expect(a3.pipelineStatus).toBe("FAILED");
    expect(a3.failureReason).toBe("cap_exceeded");

    const debits = await prisma.creditTransaction.findMany({
      where: { shopId, reason: "BG_REMOVAL_DEBIT" },
    });
    expect(debits).toHaveLength(1);
    expect(debits[0].assetId).toBe(asset1Id);

    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId } });
    expect(drop.state).toBe("COMPLETED");
  });
});

describe("pipeline tracer — Drop completion guard", () => {
  let shopId = "";
  let dropId = "";
  let asset1Id = "";
  let asset2Id = "";
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  let originalRedisUrl: string | undefined;
  let prisma: PrismaClient;

  beforeAll(async () => {
    const env = await setupPipelineEnv();
    shopId = env.shopId;
    dropId = env.dropId;
    prisma = env.prisma;
    originalRedisUrl = env.originalRedisUrl;

    asset1Id = await createAssetWithIdKey(prisma, dropId, shopId);
    asset2Id = await createAssetWithIdKey(prisma, dropId, shopId);

    const { __setVlmResponseFor } = await import("../../app/lib/ai/mock/vlm");
    __setVlmResponseFor(asset2Id, { confidence: 0.5 });

    await startWorkers(queues, workers);
  });

  afterAll(() => cleanup(workers, queues, prisma, dropId, shopId, originalRedisUrl));

  it("keeps Drop in PROCESSING when a PENDING_REVIEW binding exists", async () => {
    const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
    await bgQueue.add("bg-removal", { assetId: asset1Id, sourceR2Key: "", dropId, shopId });
    await bgQueue.add("bg-removal", { assetId: asset2Id, sourceR2Key: "", dropId, shopId });

    await pollUntil(prisma, asset1Id, (a) => a.pipelineStatus === "BOUND", 90_000);
    const a2 = await pollUntil(prisma, asset2Id, (a) => a.pipelineStatus === "CLASSIFIED", 90_000);
    expect(a2.pipelineStatus).toBe("CLASSIFIED");

    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId } });
    expect(drop.state).toBe("PROCESSING");

    const binding = await prisma.binding.findUniqueOrThrow({ where: { assetId: asset2Id } });
    expect(binding.reviewState).toBe("PENDING_REVIEW");
  }, 120_000);
});
