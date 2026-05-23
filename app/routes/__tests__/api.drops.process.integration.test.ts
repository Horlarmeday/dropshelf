// Integration tests for POST /app/api/drops/:dropId/process (issue #12).
//
// Covers the UPLOADING→PROCESSING transition through the State Machine, the
// route-level pre-check that all assets are UPLOADED, and foreign-shop
// rejection.
//
// Real Postgres. Shopify authenticator is mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeAsset, makeDrop, makeShop } from "../../lib/test/factories";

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

function postJson(dropId: string): Request {
  return new Request(`https://example.myshopify.com/app/api/drops/${dropId}/process`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}

describe("POST /app/api/drops/:dropId/process (issue #12)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "AuditLog", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    authenticateAdmin.mockReset();
  });

  it("all assets UPLOADED: returns 200 with state PROCESSING", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { dropId: string; state: string };
    expect(body.dropId).toBe(drop.id);
    expect(body.state).toBe("PROCESSING");

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("PROCESSING");
  });

  it("asset still PENDING_UPLOAD returns 409 with code uploads_in_flight", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "PENDING_UPLOAD" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("uploads_in_flight");

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");
  });

  it("drop in SCOPED returns 409 (state machine rejects SCOPED→PROCESSING)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("SCOPED");
  });

  it("drop already in PROCESSING returns 409", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("PROCESSING");
  });

  it("drop with zero assets returns 409 with code no_assets", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("no_assets");

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");
  });

  it("drop from foreign shop returns 404", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "UPLOADING" });
    await makeAsset(prisma, otherDrop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");
    const res = await action({
      request: postJson(otherDrop.id),
      params: { dropId: otherDrop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);
  });

  it("redirects for shop with subscriptionStatus NONE (guard)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.process");

    await expect(
      action({
        request: postJson(drop.id),
        params: { dropId: drop.id },
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });
});
