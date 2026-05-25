// Integration tests for POST /app/api/drops/:dropId/email-when-done (#16).
//
// The flag write is integration-tested (the button CLICK is human-verified per
// the issue's UI verification gap). Real Postgres (:5433); authenticate.admin
// mocked as the only seam.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop, makeDrop } from "../../lib/test/factories";

const authenticateAdmin = vi.hoisted(() => vi.fn());

vi.mock("../../shopify.server", () => ({
  authenticate: { admin: (request: Request) => authenticateAdmin(request) },
}));

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

beforeAll(async () => {
  await prisma.$connect();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(() => {
  authenticateAdmin.mockReset();
});

function postReq(dropId: string, body: unknown): Request {
  return new Request(
    `https://example.myshopify.com/app/api/drops/${dropId}/email-when-done`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

async function callAction(dropId: string, body: unknown): Promise<Response> {
  const { action } = await import("../app.api.drops.$dropId.email-when-done");
  return (await action({
    request: postReq(dropId, body),
    params: { dropId },
    context: {},
  } as unknown as Parameters<typeof action>[0])) as Response;
}

describe("POST /app/api/drops/:dropId/email-when-done (issue #16)", () => {
  it("sets emailWhenDone=true and persists it", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await callAction(drop.id, { enabled: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { emailWhenDone: boolean };
    expect(body.emailWhenDone).toBe(true);

    const persisted = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(persisted.emailWhenDone).toBe(true);
  });

  it("toggles emailWhenDone back to false", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, {
      state: "PROCESSING",
      emailWhenDone: true,
    });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await callAction(drop.id, { enabled: false });
    expect(res.status).toBe(200);

    const persisted = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(persisted.emailWhenDone).toBe(false);
  });

  it("404s when the session's shop does not own the Drop", async () => {
    const owner = await makeShop(prisma);
    const drop = await makeDrop(prisma, owner.id, { state: "PROCESSING" });
    const other = await makeShop(prisma);
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: other.shopifyDomain } });

    const res = await callAction(drop.id, { enabled: true });
    expect(res.status).toBe(404);

    const persisted = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(persisted.emailWhenDone).toBe(false);
  });
});
