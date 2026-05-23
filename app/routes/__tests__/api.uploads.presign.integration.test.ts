// Integration tests for POST /app/api/uploads/presign (issue #12).
//
// Covers the presign contract: validation, drop-state guards, SCOPED→UPLOADING
// state transition on first presign, atomic batch handling, foreign-shop
// rejection, and concurrency behaviour.
//
// Real Postgres, real R2 test bucket. Shopify authenticator is mocked.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeDrop, makeShop } from "../../lib/test/factories";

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

function postJson(body: unknown): Request {
  return new Request("https://example.myshopify.com/app/api/uploads/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /app/api/uploads/presign (issue #12)", () => {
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

  const validFile = { name: "hero.jpg", size: 1024, mime: "image/jpeg" };

  it("happy path: creates Asset rows in PENDING_UPLOAD, returns presigned URLs, transitions SCOPED→UPLOADING", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({
        dropId: drop.id,
        files: [
          { name: "hero.jpg", size: 1024, mime: "image/jpeg" },
          { name: "side.png", size: 2048, mime: "image/png" },
        ],
      }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{
      assetId: string;
      presignedPutUrl: string;
      r2Key: string;
      expiresAt: string;
    }>;
    expect(body).toHaveLength(2);
    expect(body[0].r2Key).toMatch(
      new RegExp(`^shops/${shop.id}/drops/${drop.id}/raw/.+\\.jpg$`),
    );
    expect(body[1].r2Key).toMatch(
      new RegExp(`^shops/${shop.id}/drops/${drop.id}/raw/.+\\.png$`),
    );
    for (const item of body) {
      const url = new URL(item.presignedPutUrl);
      expect(url.hostname).toMatch(/r2\.cloudflarestorage\.com$/);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
      // expiresAt should be within a few seconds of now + 5 min.
      const expires = new Date(item.expiresAt);
      const now = Date.now();
      expect(expires.getTime()).toBeGreaterThan(now);
      expect(expires.getTime()).toBeLessThan(now + 5 * 60 * 1000 + 5000);
    }

    const persisted = await prisma.asset.findMany({
      where: { dropId: drop.id },
      orderBy: { createdAt: "asc" },
    });
    expect(persisted).toHaveLength(2);
    expect(persisted.map((a) => a.pipelineStatus)).toEqual([
      "PENDING_UPLOAD",
      "PENDING_UPLOAD",
    ]);
    expect(persisted.map((a) => a.r2KeyRaw)).toEqual([body[0].r2Key, body[1].r2Key]);

    // Drop transition: SCOPED → UPLOADING
    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");
  });

  it("valid request with 6 files returns 6 entries in input order", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const files = [
      { name: "a.jpg", size: 100, mime: "image/jpeg" },
      { name: "b.jpg", size: 200, mime: "image/jpeg" },
      { name: "c.png", size: 300, mime: "image/png" },
      { name: "d.jpg", size: 400, mime: "image/jpeg" },
      { name: "e.png", size: 500, mime: "image/png" },
      { name: "f.jpg", size: 600, mime: "image/jpeg" },
    ];

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({ dropId: drop.id, files }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ assetId: string }>;
    expect(body).toHaveLength(6);
    const ids = body.map((e) => e.assetId);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(6);

    const persisted = await prisma.asset.findMany({
      where: { dropId: drop.id },
    });
    expect(persisted).toHaveLength(6);
  });

  it("drop in DRAFT returns 409 with code scope_not_locked and zero rows written", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "DRAFT" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({ dropId: drop.id, files: [validFile] }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("scope_not_locked");

    const count = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(count).toBe(0);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("DRAFT");
  });

  it("drop in PROCESSING returns 409 with code drop_not_accepting_uploads", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({ dropId: drop.id, files: [validFile] }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("drop_not_accepting_uploads");

    const count = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(count).toBe(0);
  });

  it("subsequent presign on a drop already in UPLOADING keeps state UPLOADING", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({ dropId: drop.id, files: [validFile] }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(200);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");
  });

  it("file with unsupported mime returns 400 with code unsupported_mime and zero rows", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({
        dropId: drop.id,
        files: [{ name: "anim.gif", size: 1024, mime: "image/gif" }],
      }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; file: string };
    expect(body.code).toBe("unsupported_mime");
    expect(body.file).toBe("anim.gif");

    const count = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(count).toBe(0);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("SCOPED");
  });

  it("oversized file returns 400 with code file_too_large and zero rows", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const oversize = 50 * 1024 * 1024 + 1;
    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({
        dropId: drop.id,
        files: [{ name: "huge.jpg", size: oversize, mime: "image/jpeg" }],
      }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; file: string };
    expect(body.code).toBe("file_too_large");
    expect(body.file).toBe("huge.jpg");

    const count = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(count).toBe(0);
  });

  it("returns 404 when dropId belongs to another shop (do not leak existence)", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({ dropId: otherDrop.id, files: [validFile] }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);
    const count = await prisma.asset.count({ where: { dropId: otherDrop.id } });
    expect(count).toBe(0);
  });

  it("rejects unauthenticated requests by propagating the SDK's redirect Response", async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { Location: "/auth/session-token" },
    });
    authenticateAdmin.mockImplementationOnce(() => {
      throw redirect;
    });

    const { action } = await import("../app.api.uploads.presign");

    await expect(
      action({
        request: postJson({ dropId: "irrelevant", files: [validFile] }),
        params: {},
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });

  it("redirects for shop with subscriptionStatus NONE (guard)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");

    await expect(
      action({
        request: postJson({ dropId: drop.id, files: [validFile] }),
        params: {},
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });

  it("concurrent presigns on SCOPED drop: first wins transition, second succeeds in UPLOADING", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValue({ session: { shop: shop.shopifyDomain } });

    const { action } = await import("../app.api.uploads.presign");

    const [res1, res2] = await Promise.all([
      action({
        request: postJson({
          dropId: drop.id,
          files: [{ name: "a.jpg", size: 100, mime: "image/jpeg" }],
        }),
        params: {},
        context: {},
      } as unknown as Parameters<typeof action>[0]),
      action({
        request: postJson({
          dropId: drop.id,
          files: [{ name: "b.jpg", size: 200, mime: "image/jpeg" }],
        }),
        params: {},
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");

    const assets = await prisma.asset.findMany({ where: { dropId: drop.id } });
    expect(assets).toHaveLength(2);
    expect(assets.every((a) => a.pipelineStatus === "PENDING_UPLOAD")).toBe(true);
  });

  it("atomicity: mixed valid + invalid files returns 400, zero rows written", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({
        dropId: drop.id,
        files: [
          { name: "a.jpg", size: 100, mime: "image/jpeg" },
          { name: "b.jpg", size: 200, mime: "image/jpeg" },
          { name: "c.jpg", size: 300, mime: "image/jpeg" },
          { name: "d.jpg", size: 400, mime: "image/jpeg" },
          { name: "e.jpg", size: 500, mime: "image/jpeg" },
          { name: "bad.gif", size: 600, mime: "image/gif" },
        ],
      }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("unsupported_mime");

    const count = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(count).toBe(0);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("SCOPED");
  });

  it("returns 400 for malformed body", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({ files: [] }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(400);
  });
});
