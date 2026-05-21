// Integration tests for GET /app/api/asset/:id/thumb-url (issue #5).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

function getReq(assetId: string): Request {
  return new Request(
    `https://example.myshopify.com/app/api/asset/${assetId}/thumb-url`,
  );
}

describe("GET /app/api/asset/:id/thumb-url (issue #5)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("returns a signed URL for the asset's processed key when present", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id);
    const asset = await makeAsset(prisma, drop.id, {
      r2KeyRaw: `shops/${shop.id}/drops/${drop.id}/raw/a.jpg`,
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/a.png`,
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { loader } = await import("../app.api.asset.$id.thumb-url");
    const res = await loader({
      request: getReq(asset.id),
      params: { id: asset.id },
      context: {},
    } as unknown as Parameters<typeof loader>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; expiresAt: string };
    const url = new URL(body.url);
    expect(url.hostname).toMatch(/r2\.cloudflarestorage\.com$/);
    expect(url.pathname).toContain("/processed/");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("falls back to the raw key when processed is not yet populated", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id);
    const asset = await makeAsset(prisma, drop.id, {
      r2KeyRaw: `shops/${shop.id}/drops/${drop.id}/raw/b.jpg`,
      r2KeyProcessed: null,
    });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { loader } = await import("../app.api.asset.$id.thumb-url");
    const res = await loader({
      request: getReq(asset.id),
      params: { id: asset.id },
      context: {},
    } as unknown as Parameters<typeof loader>[0]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string };
    expect(new URL(body.url).pathname).toContain("/raw/");
  });

  it("returns 404 when the asset belongs to a different shop", async () => {
    const ownerShop = await makeShop(prisma);
    const attackerShop = await makeShop(prisma);
    const drop = await makeDrop(prisma, ownerShop.id);
    const asset = await makeAsset(prisma, drop.id);

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: attackerShop.shopifyDomain },
    });

    const { loader } = await import("../app.api.asset.$id.thumb-url");
    const res = await loader({
      request: getReq(asset.id),
      params: { id: asset.id },
      context: {},
    } as unknown as Parameters<typeof loader>[0]);
    expect(res.status).toBe(404);
  });

  it("propagates the auth redirect Response thrown by authenticate.admin", async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { Location: "/auth/session-token" },
    });
    authenticateAdmin.mockImplementationOnce(() => {
      throw redirect;
    });

    const { loader } = await import("../app.api.asset.$id.thumb-url");
    await expect(
      loader({
        request: getReq("does-not-matter"),
        params: { id: "does-not-matter" },
        context: {},
      } as unknown as Parameters<typeof loader>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });
});
