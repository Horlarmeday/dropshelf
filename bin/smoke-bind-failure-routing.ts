// Smoke 4 — bind-shopify failure routing (issue #17).
//
// Exercises the production routing change end-to-end against the integration
// substrate. Boots the same processors the worker uses, enqueues the pipeline
// from bg-removal, and asserts the Postgres state at rest:
//
//   - Binding.reviewState         = PENDING_REVIEW
//   - Binding.failureReason       contains "variant not found"
//   - Asset.pipelineStatus        = BINDING_TO_SHOPIFY  (NOT FAILED)
//   - Asset.failureReason         is null
//   - Drop.state                  = PROCESSING          (NOT COMPLETED)
//
// Why this exists. The Smoke 4 HITL step requires a real worker, a real
// Postgres, a real Drop, and the MOCK_BIND_ALWAYS_FAIL=1 env flag from
// app/lib/ai/mock/shopifyBind.ts. The per-test `__setBindErrorFor` seam used
// by retry-policy.integration.test.ts is a unit-style fault injection point;
// this script is the live-flag fault injection point — a separate code path.
// Both must work; this script proves the live one.
//
// Usage:
//   pnpm test:up                     # docker substrate (5433 / 6380)
//   pnpm tsx bin/smoke-bind-failure-routing.ts
//
// Exits 0 on a clean smoke, non-zero (with a diff) on any assertion break.

import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import {
  buildRedisConnection,
  QUEUE_NAMES,
  closeAll,
  type BgRemovalJobData,
  type ClassifyJobData,
  type BindShopifyJobData,
} from "../worker/queues/index";
import { bgRemovalProcessor } from "../worker/queues/bg-removal";
import { classifyProcessor } from "../worker/queues/classify";
import { bindShopifyProcessor } from "../worker/queues/bind-shopify";
import { makeShop, makeDrop } from "../app/lib/test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

// Force the env onto the test substrate AND flip the bind-fail flag. The
// process.env reads happen lazily inside the adapters, so setting them here
// before any worker boots is enough.
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.REDIS_URL = TEST_REDIS_URL;
process.env.AI_PROVIDER = "mock";
process.env.AI_PROVIDER_SHOPIFY_BIND = "mock";
process.env.MOCK_BIND_ALWAYS_FAIL = "1";

let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

async function pollUntil<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (predicate(value)) return value;
    await delay(250);
  }
  throw new Error(`pollUntil(${label}) timed out after ${timeoutMs}ms`);
}

async function main(): Promise<void> {
  await closeAll();
  const prisma = new PrismaClient();

  // Fresh shop + Drop; credit cache matches a 100-credit ledger row so
  // bg-removal's budget check passes for all three assets.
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
        productTitle: "Smoke Tee",
        color: "Heather Grey",
        size: "M",
        position: 1,
      },
    ],
    scopedProductIds: [productShopifyId],
  });

  // Three assets, IDs encoded into r2KeyRaw so the mock adapters can match.
  const assetIds: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = await prisma.asset.create({
      data: {
        dropId: drop.id,
        r2KeyRaw: `shops/${shop.id}/drops/${drop.id}/raw/placeholder.jpg`,
        originalFilename: `photo-${i + 1}.jpg`,
        sizeBytes: 524288,
        mimeType: "image/jpeg",
        pipelineStatus: "UPLOADED",
      },
    });
    const key = `shops/${shop.id}/drops/${drop.id}/raw/${a.id}.jpg`;
    await prisma.asset.update({ where: { id: a.id }, data: { r2KeyRaw: key } });
    assetIds.push(a.id);
  }

  // Spin up the three workers we need.
  const queues: Queue[] = [];
  const workers: Worker[] = [];
  for (const name of QUEUE_NAMES) {
    const q = new Queue(name, { connection: buildRedisConnection(TEST_REDIS_URL) });
    queues.push(q);
    await q.drain(true);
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

  // Enqueue all three from bg-removal — the natural pipeline entry point.
  const bgQueue = queues.find((q) => q.name === "bg-removal") as Queue<BgRemovalJobData>;
  for (const assetId of assetIds) {
    await bgQueue.add("bg-removal", { assetId, sourceR2Key: "", dropId: drop.id, shopId: shop.id });
  }

  // Wait until every Binding settles. With MOCK_BIND_ALWAYS_FAIL=1 every
  // bind-shopify job throws a 404, so each Binding lands at PENDING_REVIEW.
  await pollUntil(
    async () => prisma.binding.count({ where: { dropId: drop.id, reviewState: "PENDING_REVIEW" } }),
    (count) => count === 3,
    60_000,
    "bindings reach PENDING_REVIEW",
  );

  // Read the world.
  const bindings = await prisma.binding.findMany({
    where: { dropId: drop.id },
    select: { assetId: true, reviewState: true, failureReason: true },
    orderBy: { assetId: "asc" },
  });
  const assets = await prisma.asset.findMany({
    where: { dropId: drop.id },
    select: { id: true, pipelineStatus: true, failureReason: true },
    orderBy: { id: "asc" },
  });
  const dropAfter = await prisma.drop.findUniqueOrThrow({
    where: { id: drop.id },
    select: { state: true },
  });

  // Assert + report.
  const expectedBindingState = "PENDING_REVIEW";
  const expectedBindingReason = "variant not found";
  const expectedAssetStatus = "BINDING_TO_SHOPIFY";
  const expectedDropState = "PROCESSING";

  const failures: string[] = [];
  for (const b of bindings) {
    if (b.reviewState !== expectedBindingState) {
      failures.push(`Binding[${b.assetId}].reviewState = ${b.reviewState} (expected ${expectedBindingState})`);
    }
    if (b.failureReason === null || !b.failureReason.includes(expectedBindingReason)) {
      failures.push(`Binding[${b.assetId}].failureReason = ${JSON.stringify(b.failureReason)} (expected to contain ${JSON.stringify(expectedBindingReason)})`);
    }
  }
  for (const a of assets) {
    if (a.pipelineStatus !== expectedAssetStatus) {
      failures.push(`Asset[${a.id}].pipelineStatus = ${a.pipelineStatus} (expected ${expectedAssetStatus})`);
    }
    if (a.failureReason !== null) {
      failures.push(`Asset[${a.id}].failureReason = ${JSON.stringify(a.failureReason)} (expected null)`);
    }
  }
  if (dropAfter.state !== expectedDropState) {
    failures.push(`Drop.state = ${dropAfter.state} (expected ${expectedDropState})`);
  }

  console.log("\n========== Smoke 4 — bind-failure routing ==========");
  console.log(`Drop:    ${drop.id}  state=${dropAfter.state}`);
  console.log("Bindings:");
  for (const b of bindings) {
    console.log(`  ${b.assetId}  reviewState=${b.reviewState}  failureReason=${JSON.stringify(b.failureReason)}`);
  }
  console.log("Assets:");
  for (const a of assets) {
    console.log(`  ${a.id}  pipelineStatus=${a.pipelineStatus}  failureReason=${JSON.stringify(a.failureReason)}`);
  }
  console.log("====================================================\n");

  // Cleanup workers + queues.
  for (const w of workers.reverse()) await w.close().catch(() => {});
  for (const q of queues.reverse()) {
    await q.drain(true).catch(() => {});
    await q.close().catch(() => {});
  }
  // Cleanup test rows so re-runs don't accrue.
  await prisma.binding.deleteMany({ where: { dropId: drop.id } });
  await prisma.asset.deleteMany({ where: { dropId: drop.id } });
  await prisma.drop.deleteMany({ where: { id: drop.id } });
  await prisma.creditTransaction.deleteMany({ where: { shopId: shop.id } });
  await prisma.shop.deleteMany({ where: { id: shop.id } });
  await prisma.$disconnect();

  if (failures.length > 0) {
    console.error("FAIL:");
    for (const line of failures) console.error("  " + line);
    process.exit(1);
  }
  console.log("PASS — bind-failure routing landed every Binding in PENDING_REVIEW with the asset+drop holding correctly.");
  process.exit(0);
}

main().catch((err) => {
  console.error("smoke crashed:", err);
  process.exit(2);
});
