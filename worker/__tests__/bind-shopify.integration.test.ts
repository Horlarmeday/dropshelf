// Integration tests for the bind-shopify worker + LiveShopifyBindAdapter
// (issue #14). Real Postgres, real BullMQ; the Shopify GraphQL transport is a
// fixture-driven fake injected into clientForShop through the adapter's test
// seam (__setLiveBindDeps). We never mock clientForShop itself — the factory
// assembles the real client over the fake transport, so the worker exercises
// the true call sequence.
//
// AI_PROVIDER_SHOPIFY_BIND=live flips only the bind stage to the live adapter;
// the rest of the pipeline (not run here) stays on mock.

import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue, Worker, type Job } from "bullmq";

import { buildRedisConnection } from "../queues/index";
import type { BindShopifyJobData } from "../queues/index";
import { bindShopifyProcessor } from "../queues/bind-shopify";
import { makeShop, makeDrop, makeAsset, makeBinding } from "../../app/lib/test/factories";
import {
  __setLiveBindDeps,
  __resetLiveBindDeps,
} from "../../app/lib/ai/live/shopifyBind";
import type {
  ShopifyTransport,
  ShopifyTransportRequest,
} from "../../app/lib/shopify-client";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const TEST_TOKEN = "shpat_test_DO_NOT_LOG_THIS";

// ─────────────────────────────────────────────────────────────────────────
// Fake transport that recognizes which operation it's serving by matching on
// the GraphQL operation string, and records every request for assertions.
// ─────────────────────────────────────────────────────────────────────────

interface OpResponses {
  productUpdate?: () => unknown;
  productVariantAppendMedia?: () => unknown;
  mediaById?: () => unknown;
}

interface FakeTransport {
  transport: ShopifyTransport;
  requests: ShopifyTransportRequest[];
  opCounts: Record<string, number>;
}

function opNameOf(body: string): string {
  if (body.includes("productUpdate")) return "productUpdate";
  if (body.includes("productVariantAppendMedia")) return "productVariantAppendMedia";
  if (body.includes("node(")) return "mediaById";
  return "unknown";
}

function makeFakeTransport(responses: OpResponses): FakeTransport {
  const requests: ShopifyTransportRequest[] = [];
  const opCounts: Record<string, number> = {
    productUpdate: 0,
    productVariantAppendMedia: 0,
    mediaById: 0,
  };

  const okThrottle = {
    requestedQueryCost: 10,
    actualQueryCost: 10,
    throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 1000, restoreRate: 50 },
  };

  const transport: ShopifyTransport = async (req) => {
    requests.push(req);
    const op = opNameOf(req.body);
    opCounts[op] = (opCounts[op] ?? 0) + 1;

    let data: unknown;
    if (op === "productUpdate" && responses.productUpdate) data = responses.productUpdate();
    else if (op === "productVariantAppendMedia" && responses.productVariantAppendMedia)
      data = responses.productVariantAppendMedia();
    else if (op === "mediaById" && responses.mediaById) data = responses.mediaById();
    else throw new Error(`fake transport: no response for op "${op}"`);

    return { status: 200, json: { data, extensions: { cost: okThrottle } } };
  };

  return { transport, requests, opCounts };
}

// Default success fixtures.
const MEDIA_ID = "gid://shopify/MediaImage/live-123";

function productUpdateOk(alt: string, status = "READY") {
  return () => ({
    productUpdate: {
      product: {
        id: "gid://shopify/Product/1",
        media: { nodes: [{ id: MEDIA_ID, alt, status, mediaContentType: "IMAGE" }] },
      },
      userErrors: [],
    },
  });
}

function variantAppendOk() {
  return () => ({
    productVariantAppendMedia: {
      productVariants: [{ id: "gid://shopify/ProductVariant/1" }],
      userErrors: [],
    },
  });
}

function mediaByIdExists(status = "READY") {
  return () => ({ node: { id: MEDIA_ID, status } });
}

function mediaByIdMissing() {
  return () => ({ node: null });
}

// ─────────────────────────────────────────────────────────────────────────
// DB + worker harness
// ─────────────────────────────────────────────────────────────────────────

const prisma = new PrismaClient();
let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

interface Seeded {
  shopId: string;
  shopifyDomain: string;
  dropId: string;
  assetId: string;
  bindingId: string;
  productShopifyId: string;
  variantShopifyId: string;
  sessionId: string;
}

async function seed(opts: {
  role?: "HERO" | "GALLERY";
  shopifyMediaId?: string | null;
  withSession?: boolean;
} = {}): Promise<Seeded> {
  const role = opts.role ?? "HERO";
  const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE", planTier: "STARTER" });
  const productShopifyId = `gid://shopify/Product/${uniq()}`;
  const variantShopifyId = `gid://shopify/ProductVariant/${uniq()}`;

  let sessionId = "";
  if (opts.withSession !== false) {
    sessionId = `offline_${shop.shopifyDomain}_${uniq()}`;
    await prisma.session.create({
      data: {
        id: sessionId,
        shop: shop.shopifyDomain,
        state: "",
        isOnline: false,
        accessToken: TEST_TOKEN,
        scope: "write_products",
      },
    });
  }

  const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
  const tag = uniq();
  const asset = await makeAsset(prisma, drop.id, {
    pipelineStatus: "CLASSIFIED",
    r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/${tag}.png`,
  });
  const binding = await makeBinding(prisma, asset.id, {
    reviewState: "AUTO_BOUND",
    proposedProductShopifyId: productShopifyId,
    proposedVariantShopifyId: variantShopifyId,
    proposedRole: role,
    finalProductShopifyId: productShopifyId,
    finalVariantShopifyId: variantShopifyId,
    finalRole: role,
    altText: `alt-${tag}`,
    shopifyMediaId: opts.shopifyMediaId ?? null,
  });

  return {
    shopId: shop.id,
    shopifyDomain: shop.shopifyDomain,
    dropId: drop.id,
    assetId: asset.id,
    bindingId: binding.id,
    productShopifyId,
    variantShopifyId,
    sessionId,
  };
}

async function cleanupSeed(s: Seeded): Promise<void> {
  await prisma.binding.deleteMany({ where: { dropId: s.dropId } }).catch(() => {});
  await prisma.asset.deleteMany({ where: { dropId: s.dropId } }).catch(() => {});
  await prisma.drop.deleteMany({ where: { id: s.dropId } }).catch(() => {});
  await prisma.session.deleteMany({ where: { shop: s.shopifyDomain } }).catch(() => {});
  await prisma.shop.deleteMany({ where: { id: s.shopId } }).catch(() => {});
}

// Run one bind-shopify job through a real Worker and wait for terminal state.
// Returns captured jobLogger lines and the finished Job for payload assertions.
async function runBindJob(
  s: Seeded,
  logSink: string[],
): Promise<{ job: Job<BindShopifyJobData> }> {
  const queueName = "bind-shopify";
  const queue = new Queue<BindShopifyJobData>(queueName, {
    connection: buildRedisConnection(TEST_REDIS_URL),
  });
  await queue.drain(true);

  const worker = new Worker(
    queueName,
    (j: Job<BindShopifyJobData>) => bindShopifyProcessor(j),
    { connection: buildRedisConnection(TEST_REDIS_URL), concurrency: 1 },
  );
  await worker.waitUntilReady();

  const job = await queue.add(queueName, {
    assetId: s.assetId,
    cutoutR2Key: "",
    shopId: s.shopId,
    productVariantId: s.variantShopifyId,
    dropId: s.dropId,
  });

  // Poll asset to terminal (BOUND or FAILED).
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const asset = await prisma.asset.findUniqueOrThrow({
      where: { id: s.assetId },
      select: { pipelineStatus: true },
    });
    if (asset.pipelineStatus === "BOUND" || asset.pipelineStatus === "FAILED") break;
    await delay(150);
  }

  const finished = await queue.getJob(job.id!);
  await worker.close();
  await queue.drain(true);
  await queue.close();
  void logSink;
  return { job: finished as Job<BindShopifyJobData> };
}

// ─────────────────────────────────────────────────────────────────────────

const logLines: string[] = [];

beforeEach(() => {
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.AI_PROVIDER = "mock";
  process.env.AI_PROVIDER_SHOPIFY_BIND = "live";
  logLines.length = 0;
});

afterEach(() => {
  __resetLiveBindDeps();
  delete process.env.AI_PROVIDER_SHOPIFY_BIND;
});

describe("bind-shopify worker — happy path HERO", () => {
  it("calls productUpdate then productVariantAppendMedia; persists shopifyMediaId; asset BOUND", async () => {
    const s = await seed({ role: "HERO" });
    const binding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
    const fake = makeFakeTransport({
      productUpdate: productUpdateOk(binding.altText!),
      productVariantAppendMedia: variantAppendOk(),
      mediaById: mediaByIdExists(),
    });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}?sig=abc`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      expect(fake.opCounts.productUpdate).toBe(1);
      expect(fake.opCounts.productVariantAppendMedia).toBe(1);

      // productUpdate carried the signed R2 URL as originalSource.
      const updateReq = fake.requests.find((r) => r.body.includes("productUpdate"))!;
      expect(updateReq.body).toContain("https://r2.example/");
      expect(updateReq.body).toContain("?sig=abc");

      // variant append carried the final variant id and the created media id.
      const appendReq = fake.requests.find((r) =>
        r.body.includes("productVariantAppendMedia"),
      )!;
      expect(appendReq.body).toContain(s.variantShopifyId);
      expect(appendReq.body).toContain(MEDIA_ID);

      const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(finalAsset.pipelineStatus).toBe("BOUND");
      const finalBinding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
      expect(finalBinding.shopifyMediaId).toBe(MEDIA_ID);
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — happy path GALLERY", () => {
  it("calls productUpdate only; no productVariantAppendMedia; asset BOUND", async () => {
    const s = await seed({ role: "GALLERY" });
    const binding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
    const fake = makeFakeTransport({
      productUpdate: productUpdateOk(binding.altText!),
      mediaById: mediaByIdExists(),
    });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}?sig=gal`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      expect(fake.opCounts.productUpdate).toBe(1);
      expect(fake.opCounts.productVariantAppendMedia).toBe(0);

      const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(finalAsset.pipelineStatus).toBe("BOUND");
      const finalBinding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
      expect(finalBinding.shopifyMediaId).toBe(MEDIA_ID);
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — idempotency: existing media still present", () => {
  it("queries media(id) and skips re-binding; zero mutations", async () => {
    const s = await seed({ role: "HERO", shopifyMediaId: MEDIA_ID });
    const fake = makeFakeTransport({ mediaById: mediaByIdExists() });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      expect(fake.opCounts.mediaById).toBe(1);
      expect(fake.opCounts.productUpdate).toBe(0);
      expect(fake.opCounts.productVariantAppendMedia).toBe(0);

      const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(finalAsset.pipelineStatus).toBe("BOUND");
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — idempotency: existing media missing on Shopify", () => {
  it("falls through to a fresh bind and overwrites the stale media id", async () => {
    const s = await seed({ role: "GALLERY", shopifyMediaId: "gid://shopify/MediaImage/stale" });
    const binding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
    const fake = makeFakeTransport({
      mediaById: mediaByIdMissing(),
      productUpdate: productUpdateOk(binding.altText!),
    });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      expect(fake.opCounts.mediaById).toBe(1);
      expect(fake.opCounts.productUpdate).toBe(1);

      const finalBinding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
      expect(finalBinding.shopifyMediaId).toBe(MEDIA_ID);
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — MissingShopAuthError", () => {
  it("marks asset FAILED with failureReason needs_reauth when the Session is gone", async () => {
    const s = await seed({ role: "HERO", withSession: false });
    const fake = makeFakeTransport({});
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      // No session → factory aborts before any GraphQL call.
      expect(fake.requests).toHaveLength(0);

      const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(finalAsset.pipelineStatus).toBe("FAILED");
      expect(finalAsset.failureReason).toBe("needs_reauth");
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — productUpdate userErrors", () => {
  it("routes Binding to PENDING_REVIEW with failureReason; Asset stays BINDING_TO_SHOPIFY (#17)", async () => {
    const s = await seed({ role: "HERO" });
    const fake = makeFakeTransport({
      productUpdate: () => ({
        productUpdate: { product: null, userErrors: [{ field: "media", message: "invalid source" }] },
      }),
    });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      expect(fake.opCounts.productUpdate).toBe(1);
      expect(fake.opCounts.productVariantAppendMedia).toBe(0);

      // Per issue #17: persistent bind failures route the Binding into the
      // Review Queue rather than marking the Asset FAILED. The Asset stays
      // at BINDING_TO_SHOPIFY (non-terminal so the Drop holds in
      // PROCESSING); the Binding carries the underlying error message.
      const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(finalAsset.pipelineStatus).toBe("BINDING_TO_SHOPIFY");
      expect(finalAsset.failureReason).toBeNull();

      const finalBinding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
      expect(finalBinding.reviewState).toBe("PENDING_REVIEW");
      expect(finalBinding.failureReason).toContain("shopify_bind_error");
      expect(finalBinding.failureReason).toContain("invalid source");
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — productVariantAppendMedia userErrors", () => {
  it("routes Binding to PENDING_REVIEW after media was created (orphan documented; #17)", async () => {
    const s = await seed({ role: "HERO" });
    const binding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
    const fake = makeFakeTransport({
      productUpdate: productUpdateOk(binding.altText!),
      mediaById: mediaByIdExists(),
      productVariantAppendMedia: () => ({
        productVariantAppendMedia: {
          productVariants: null,
          userErrors: [{ field: "mediaIds", message: "media not ready" }],
        },
      }),
    });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}`,
      log: (line) => logLines.push(line),
    });

    try {
      await runBindJob(s, logLines);

      expect(fake.opCounts.productUpdate).toBe(1);
      expect(fake.opCounts.productVariantAppendMedia).toBe(1);

      // #17: persistent bind failure surfaces in the Review Queue via the
      // Binding, not as a terminal-FAILED Asset. The orphaned mediaImage
      // is still documented elsewhere (see the original comment in this
      // test's context); reconciliation is the Review-Queue merchant
      // action, owned by #18.
      const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: s.assetId } });
      expect(finalAsset.pipelineStatus).toBe("BINDING_TO_SHOPIFY");
      expect(finalAsset.failureReason).toBeNull();

      const finalBinding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
      expect(finalBinding.reviewState).toBe("PENDING_REVIEW");
      expect(finalBinding.failureReason).toContain("shopify_bind_error");
    } finally {
      await cleanupSeed(s);
    }
  });
});

describe("bind-shopify worker — token leak guards", () => {
  it("never serializes the access token into job payload or jobLogger output", async () => {
    const s = await seed({ role: "GALLERY" });
    const binding = await prisma.binding.findUniqueOrThrow({ where: { id: s.bindingId } });
    const fake = makeFakeTransport({
      productUpdate: productUpdateOk(binding.altText!),
      mediaById: mediaByIdExists(),
    });
    __setLiveBindDeps({
      clientFactory: (shopId) => ({ shopId, __transport: fake.transport }),
      signGet: async (key) => `https://r2.example/${key}`,
      log: (line) => logLines.push(line),
    });

    try {
      const { job } = await runBindJob(s, logLines);

      expect(JSON.stringify(job.data)).not.toContain(TEST_TOKEN);
      expect(JSON.stringify(job.returnvalue ?? {})).not.toContain(TEST_TOKEN);
      expect(logLines.join("\n")).not.toContain(TEST_TOKEN);
      expect(logLines.join("\n")).not.toContain("shpat_test_");
    } finally {
      await cleanupSeed(s);
    }
  });
});
