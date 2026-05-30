// Integration tests for POST /app/api/drops/:dropId/finish (issue #18).
//
// The "Finish Drop" button's action. Fires the PIPELINE_DRAINED event
// against the Drop state machine — PROCESSING → COMPLETED — with the
// existing allAssetsTerminal + hasNoPendingReviewBindings guards. On a guard
// failure the route returns 409 with the machine's reason verbatim (the UI
// keeps the Finish button disabled until the merchant resolves the cause).
// On success the Drop row is persisted as COMPLETED and the response carries
// the redirect target (/app/drops/:dropId/summary).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeAsset, makeBinding, makeDrop, makeShop } from "../../lib/test/factories";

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

function postReq(dropId: string): Request {
  return new Request(`https://example.myshopify.com/app/api/drops/${dropId}/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
}

async function invokeAction(req: Request, dropId: string) {
  const { action } = await import("../app.api.drops.$dropId.finish");
  return action({
    request: req,
    params: { dropId },
    context: {},
  } as unknown as Parameters<typeof action>[0]);
}

describe("POST /app/api/drops/:dropId/finish (issue #18)", () => {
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

  it("happy path: all bindings non-pending + all assets terminal → COMPLETED + redirect target", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const a1 = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    const a2 = await makeAsset(prisma, drop.id, { pipelineStatus: "REJECTED" });
    await makeBinding(prisma, a1.id, { reviewState: "ACCEPTED" });
    await makeBinding(prisma, a2.id, { reviewState: "REJECTED" });

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    const res = await invokeAction(postReq(drop.id), drop.id);

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      dropId: string;
      state: string;
      redirectTo: string;
    };
    expect(body.dropId).toBe(drop.id);
    expect(body.state).toBe("COMPLETED");
    expect(body.redirectTo).toBe(`/app/drops/${drop.id}/summary`);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("COMPLETED");
  });

  it("pending review remains → 409 with guard reason", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const a1 = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    await makeBinding(prisma, a1.id, { reviewState: "PENDING_REVIEW" });

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    const res = await invokeAction(postReq(drop.id), drop.id);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; reason: string };
    expect(body.code).toBe("pipeline_not_drained");
    expect(body.reason).toMatch(/PENDING_REVIEW|pending reviews/i);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("PROCESSING");
  });

  it("asset still in-flight → 409 with guard reason", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const a1 = await makeAsset(prisma, drop.id, { pipelineStatus: "BG_REMOVING" });
    await makeBinding(prisma, a1.id, { reviewState: "ACCEPTED" });

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    const res = await invokeAction(postReq(drop.id), drop.id);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; reason: string };
    expect(body.code).toBe("pipeline_not_drained");
    expect(body.reason).toMatch(/still in-flight|in-flight/i);
  });

  it("Drop not in PROCESSING (e.g. SCOPED) → 409 invalid_drop_state", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "SCOPED" });

    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });
    const res = await invokeAction(postReq(drop.id), drop.id);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("invalid_drop_state");
  });

  it("wrong-shop session: 404 drop_not_found", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const otherShop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: otherShop.shopifyDomain } });

    const res = await invokeAction(postReq(drop.id), drop.id);
    expect(res.status).toBe(404);
  });

  it("missing dropId param: 400", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const { action } = await import("../app.api.drops.$dropId.finish");
    const res = await action({
      request: postReq("ignored"),
      params: {},
      context: {},
    } as unknown as Parameters<typeof action>[0]);
    expect(res.status).toBe(400);
  });
});
