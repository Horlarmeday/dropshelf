// Integration tests for POST /app/api/drops/:dropId/discard-pending (issue #17).
//
// The Save-and-exit modal calls this when the merchant decides to leave with
// unfinished uploads. Only PENDING_UPLOAD assets are deleted — every other
// pipelineStatus is left alone (defensive guard so a stale tab can't wipe
// uploaded/bound photos).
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

function postJson(dropId: string, assetIds: string[]): Request {
  return new Request(
    `https://example.myshopify.com/app/api/drops/${dropId}/discard-pending`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetIds }),
    },
  );
}

describe("POST /app/api/drops/:dropId/discard-pending (issue #17)", () => {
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

  it("deletes only PENDING_UPLOAD assets and returns the deleted count", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    const pending1 = await makeAsset(prisma, drop.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });
    const pending2 = await makeAsset(prisma, drop.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });
    // An UPLOADED asset must NOT be deleted even if the client passes its ID
    // (defensive guard against a stale snapshot).
    const uploaded = await makeAsset(prisma, drop.id, {
      pipelineStatus: "UPLOADED",
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import(
      "../app.api.drops.$dropId.discard-pending"
    );
    const res = await action({
      request: postJson(drop.id, [pending1.id, pending2.id, uploaded.id]),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { deletedCount: number };
    expect(body.deletedCount).toBe(2);

    // Pending assets gone, uploaded survives.
    const remaining = await prisma.asset.findMany({
      where: { dropId: drop.id },
      select: { id: true },
    });
    expect(remaining.map((a) => a.id).sort()).toEqual([uploaded.id].sort());
  });

  it("is idempotent: repeated calls with the same IDs return deletedCount=0 the second time", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    const pending = await makeAsset(prisma, drop.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });

    authenticateAdmin.mockResolvedValue({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import(
      "../app.api.drops.$dropId.discard-pending"
    );

    const first = await action({
      request: postJson(drop.id, [pending.id]),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);
    expect(first.status).toBe(200);
    expect(((await first.json()) as { deletedCount: number }).deletedCount).toBe(1);

    const second = await action({
      request: postJson(drop.id, [pending.id]),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { deletedCount: number }).deletedCount).toBe(0);
  });

  it("foreign-shop session: returns 404 and deletes nothing", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "UPLOADING" });
    const pending = await makeAsset(prisma, otherDrop.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const { action } = await import(
      "../app.api.drops.$dropId.discard-pending"
    );
    const res = await action({
      request: postJson(otherDrop.id, [pending.id]),
      params: { dropId: otherDrop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);

    const survivor = await prisma.asset.findUnique({
      where: { id: pending.id },
    });
    expect(survivor).not.toBeNull();
  });

  it("rejects malformed body (non-array assetIds) with 400", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import(
      "../app.api.drops.$dropId.discard-pending"
    );
    const res = await action({
      request: new Request(
        `https://example.myshopify.com/app/api/drops/${drop.id}/discard-pending`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assetIds: "not-an-array" }),
        },
      ),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(400);
  });

  it("empty assetIds array returns 200 with deletedCount=0 (no-op)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import(
      "../app.api.drops.$dropId.discard-pending"
    );
    const res = await action({
      request: postJson(drop.id, []),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { deletedCount: number };
    expect(body.deletedCount).toBe(0);
  });

  it("cross-drop IDs are filtered (only deletes assets that belong to the param dropId)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const dropA = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    const dropB = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    const pendingA = await makeAsset(prisma, dropA.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });
    const pendingB = await makeAsset(prisma, dropB.id, {
      pipelineStatus: "PENDING_UPLOAD",
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import(
      "../app.api.drops.$dropId.discard-pending"
    );
    const res = await action({
      // Caller addresses dropA but passes dropB's asset ID too.
      request: postJson(dropA.id, [pendingA.id, pendingB.id]),
      params: { dropId: dropA.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { deletedCount: number };
    expect(body.deletedCount).toBe(1);

    const survivor = await prisma.asset.findUnique({
      where: { id: pendingB.id },
    });
    expect(survivor).not.toBeNull();
    expect(survivor?.pipelineStatus).toBe("PENDING_UPLOAD");
  });
});
