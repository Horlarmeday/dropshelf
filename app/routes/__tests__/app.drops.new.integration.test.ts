// Integration tests for the "New Drop" action.
//
// POST /app/drops/new creates a DRAFT drop for the session's shop and 302s
// to /app/drops/new/scope?dropId=<id>. The action authenticates via the
// Shopify SDK and pulls staffId from the session.

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeShop } from "../../lib/test/factories";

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

describe("/app/drops/new (integration)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    authenticateAdmin.mockReset();
  });

  it("POST creates a DRAFT drop for the session's shop and 302s to /app/drops/new/scope?dropId=<id>", async () => {
    const shop = await makeShop(prisma);
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain, onlineAccessInfo: { associated_user: { id: 12345 } } },
    });

    const { action } = await import("../app.drops.new_");
    const res = await action({
      request: new Request("https://example.com/app/drops/new", { method: "POST" }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);

    expect(res.status).toBe(302);
    const location = res.headers.get("Location");
    expect(location).toMatch(/^\/app\/drops\/new\/scope\?dropId=/);

    const dropId = new URL(`http://x${location}`).searchParams.get("dropId");
    expect(dropId).toBeTruthy();
    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId! } });
    expect(drop.state).toBe("DRAFT");
    expect(drop.shopId).toBe(shop.id);
  });

  it("staffId on the created drop comes from the Shopify session", async () => {
    const shop = await makeShop(prisma);
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain, onlineAccessInfo: { associated_user: { id: 98765 } } },
    });

    const { action } = await import("../app.drops.new_");
    const res = await action({
      request: new Request("https://example.com/app/drops/new", { method: "POST" }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    const dropId = new URL(`http://x${res.headers.get("Location")!}`).searchParams.get("dropId");
    const drop = await prisma.drop.findUniqueOrThrow({ where: { id: dropId! } });
    expect(drop.createdByStaffId).toBe("98765");
    expect(drop.lastEditedByStaffId).toBe("98765");
  });

  it("creates a fresh drop per click — two POSTs yield two distinct rows", async () => {
    const shop = await makeShop(prisma);
    authenticateAdmin.mockResolvedValue({
      session: { shop: shop.shopifyDomain, onlineAccessInfo: { associated_user: { id: 1 } } },
    });

    const { action } = await import("../app.drops.new_");
    const r1 = await action({
      request: new Request("https://example.com/app/drops/new", { method: "POST" }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    const r2 = await action({
      request: new Request("https://example.com/app/drops/new", { method: "POST" }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    expect(r1.headers.get("Location")).not.toBe(r2.headers.get("Location"));
    const rows = await prisma.drop.findMany({ where: { shopId: shop.id } });
    expect(rows).toHaveLength(2);
  });
});
