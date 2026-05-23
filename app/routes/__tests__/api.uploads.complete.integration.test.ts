// Integration tests for POST /app/api/uploads/:assetId/complete (issue #12).
//
// Covers the completion contract: PENDING_UPLOAD→UPLOADED transition through
// the State Machine, BG-removal job enqueue, idempotency on retry, and
// foreign-shop rejection.
//
// Real Postgres, real Redis (BullMQ). Shopify authenticator is mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { Queue } from "bullmq";

import { makeAsset, makeDrop, makeShop } from "../../lib/test/factories";
import { buildRedisConnection, BG_REMOVAL_QUEUE, type BgRemovalJobData } from "../../lib/queues";

const authenticateAdmin = vi.hoisted(() => vi.fn());

vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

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
  const queue = new Queue(queueName, {
    connection: buildRedisConnection(),
  });
  try {
    return await queue.count();
  } finally {
    await queue.close();
  }
}

async function drainQueue(queueName: string): Promise<void> {
  const queue = new Queue(queueName, {
    connection: buildRedisConnection(),
  });
  try {
    await queue.drain();
  } finally {
    await queue.close();
  }
}

describe("POST /app/api/uploads/:assetId/complete (issue #12)", () => {
  beforeAll(async () => {
    await prisma.$connect();
    await drainQueue(BG_REMOVAL_QUEUE);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "AuditLog", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    await drainQueue(BG_REMOVAL_QUEUE);
    authenticateAdmin.mockReset();
  });

  async function setupCompleteTest(
    assetOverrides: Record<string, unknown> = {},
  ) {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    const asset = await makeAsset(prisma, drop.id, {
      pipelineStatus: "PENDING_UPLOAD",
      ...assetOverrides,
    });
    return { shop, drop, asset };
  }

  it("PENDING_UPLOAD→UPLOADED: returns 200, enqueues bg-removal job, drop state unchanged", async () => {
    const { shop, drop, asset } = await setupCompleteTest();

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.$assetId.complete");
    const res = await action({
      request: postJson(asset.id),
      params: { assetId: asset.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { assetId: string; pipelineStatus: string };
    expect(body.assetId).toBe(asset.id);
    expect(body.pipelineStatus).toBe("UPLOADED");

    const reloaded = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(reloaded.pipelineStatus).toBe("UPLOADED");

    const jobCount = await countJobs(BG_REMOVAL_QUEUE);
    expect(jobCount).toBe(1);

    // Drop state should NOT change
    const reloadedDrop = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloadedDrop.state).toBe("UPLOADING");
  });

  it("idempotent: UPLOADED already (browser retry) returns 200, no new job", async () => {
    const { shop, asset } = await setupCompleteTest({ pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.$assetId.complete");
    const res = await action({
      request: postJson(asset.id),
      params: { assetId: asset.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { pipelineStatus: string };
    expect(body.pipelineStatus).toBe("UPLOADED");

    const jobCount = await countJobs(BG_REMOVAL_QUEUE);
    expect(jobCount).toBe(0);
  });

  it("BG_REMOVING → 409 with current pipelineStatus in body", async () => {
    const { shop, asset } = await setupCompleteTest({ pipelineStatus: "BG_REMOVING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.$assetId.complete");
    const res = await action({
      request: postJson(asset.id),
      params: { assetId: asset.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { pipelineStatus: string };
    expect(body.pipelineStatus).toBe("BG_REMOVING");
  });

  it("asset not found → 404", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.$assetId.complete");
    const res = await action({
      request: postJson("nonexistent"),
      params: { assetId: "nonexistent" },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);
  });

  it("asset from foreign shop → 404 (do not leak existence)", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "UPLOADING" });
    const asset = await makeAsset(prisma, otherDrop.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.$assetId.complete");
    const res = await action({
      request: postJson(asset.id),
      params: { assetId: asset.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);
  });

  it("three rapid completion pings produce exactly one BG-removal job", async () => {
    const { shop, asset } = await setupCompleteTest();

    authenticateAdmin.mockResolvedValue({ session: { shop: shop.shopifyDomain } });

    const { action } = await import("../app.api.uploads.$assetId.complete");

    const results = await Promise.all([
      action({
        request: postJson(asset.id),
        params: { assetId: asset.id },
        context: {},
      } as unknown as Parameters<typeof action>[0]),
      action({
        request: postJson(asset.id),
        params: { assetId: asset.id },
        context: {},
      } as unknown as Parameters<typeof action>[0]),
      action({
        request: postJson(asset.id),
        params: { assetId: asset.id },
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ]);

    expect(results.every((r) => r.status === 200)).toBe(true);

    const jobCount = await countJobs(BG_REMOVAL_QUEUE);
    expect(jobCount).toBe(1);
  });

  it("redirects for shop with subscriptionStatus NONE (guard)", async () => {
    const { shop, asset } = await setupCompleteTest();
    await prisma.shop.update({ where: { id: shop.id }, data: { subscriptionStatus: "NONE" } });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.$assetId.complete");

    await expect(
      action({
        request: postJson(asset.id),
        params: { assetId: asset.id },
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });
});
