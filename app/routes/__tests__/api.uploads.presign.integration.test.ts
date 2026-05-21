// Integration tests for POST /app/api/uploads/presign (issue #5).
//
// Real Postgres, real R2 test bucket. The only mock is the Shopify
// authenticator — bringing up a real OAuth/session-token loop in tests is
// out of scope and would test the SDK rather than the route. Auth-reject
// paths use the same mock to assert what the route does when the SDK throws
// the redirect Response.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

describe("POST /app/api/uploads/presign (issue #5)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("happy path: creates Asset rows in PENDING_UPLOAD and returns presigned URLs", async () => {
    const shop = await makeShop(prisma);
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
        request: postJson({
          dropId: "irrelevant",
          files: [{ name: "x.jpg", size: 1, mime: "image/jpeg" }],
        }),
        params: {},
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });

  it("rejects an unsupported mime type with 415", async () => {
    const shop = await makeShop(prisma);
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

    expect(res.status).toBe(415);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/unsupported mime type/);

    const persisted = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(persisted).toBe(0);
  });

  it("rejects an oversized file with 413 and creates no asset rows", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const oversize = 50 * 1024 * 1024 + 1; // limit + 1 byte
    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({
        dropId: drop.id,
        files: [{ name: "huge.jpg", size: oversize, mime: "image/jpeg" }],
      }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(413);
    const persisted = await prisma.asset.count({ where: { dropId: drop.id } });
    expect(persisted).toBe(0);
  });

  it("rejects a malformed body with 400", async () => {
    const shop = await makeShop(prisma);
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

  it("returns 404 when dropId does not belong to the authenticated shop", async () => {
    const shopA = await makeShop(prisma);
    const shopB = await makeShop(prisma);
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const { action } = await import("../app.api.uploads.presign");
    const res = await action({
      request: postJson({
        dropId: otherDrop.id,
        files: [{ name: "a.jpg", size: 10, mime: "image/jpeg" }],
      }),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);
    const persisted = await prisma.asset.count({ where: { dropId: otherDrop.id } });
    expect(persisted).toBe(0);
  });
});
