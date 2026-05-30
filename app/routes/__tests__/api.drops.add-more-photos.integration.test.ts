// Integration tests for POST /app/api/drops/:dropId/add-more-photos (issue #17).
//
// Covers the PROCESSING→UPLOADING re-entry transition through the State
// Machine. The merchant clicks "Add more photos" on the processing screen
// while their Drop is mid-pipeline; the action transitions the Drop back to
// UPLOADING (so /app/drops/new/upload?dropId=… renders the upload UI again)
// without touching any of the assets already in flight.
//
// Why a dedicated action endpoint (option b in the prompt) rather than a
// query-flag on the upload loader (option a): keeps the loader idempotent
// (no side effects on GET), makes the transition explicit and auditable, and
// returns the proper 409 on an illegal transition (e.g. COMPLETED) without
// having to encode "this GET secretly mutated state" in the loader.
//
// Real Postgres. Shopify authenticator is mocked.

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

function postJson(dropId: string): Request {
  return new Request(
    `https://example.myshopify.com/app/api/drops/${dropId}/add-more-photos`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    },
  );
}

describe("POST /app/api/drops/:dropId/add-more-photos (issue #17)", () => {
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

  it("Drop in PROCESSING with mixed-state assets: redirects to upload route with Drop now in UPLOADING; assets untouched", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const boundAsset = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    const inFlightAsset = await makeAsset(prisma, drop.id, {
      pipelineStatus: "BG_REMOVING",
    });
    // Mirror real-world: a BOUND asset has an AUTO_BOUND Binding next to it.
    await makeBinding(prisma, boundAsset.id, { reviewState: "AUTO_BOUND" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.add-more-photos");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    // Redirect back to the upload wizard with the existing dropId so the
    // merchant lands on the same Drop's upload screen.
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      `/app/drops/new/upload?dropId=${drop.id}`,
    );

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");

    // The existing assets must NOT be reset — they keep going through the
    // pipeline in the background. The worker's idempotent-no-op guards
    // (e.g. classify.ts's existingBinding short-circuit, bg-removal.ts's
    // PAST_BG_REMOVAL check) handle them safely.
    const reloadedBound = await prisma.asset.findUniqueOrThrow({
      where: { id: boundAsset.id },
    });
    expect(reloadedBound.pipelineStatus).toBe("BOUND");
    const reloadedInFlight = await prisma.asset.findUniqueOrThrow({
      where: { id: inFlightAsset.id },
    });
    expect(reloadedInFlight.pipelineStatus).toBe("BG_REMOVING");

    const reloadedBinding = await prisma.binding.findUniqueOrThrow({
      where: { assetId: boundAsset.id },
    });
    expect(reloadedBinding.reviewState).toBe("AUTO_BOUND");
  });

  it("Drop in COMPLETED: returns 409, state unchanged", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "COMPLETED" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.add-more-photos");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("invalid_drop_state");

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("COMPLETED");
  });

  it("Drop in UPLOADING already: returns 409 (only PROCESSING is a valid source for ADD_MORE_PHOTOS)", async () => {
    // Defensive guard. The state machine's transition table only declares
    // ADD_MORE_PHOTOS from PROCESSING. Calling it from UPLOADING is a no-op
    // semantically but the action should still reject with 409 so the UI
    // gets a clean signal.
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, { state: "UPLOADING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "PENDING_UPLOAD" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.add-more-photos");
    const res = await action({
      request: postJson(drop.id),
      params: { dropId: drop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(409);

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("UPLOADING");
  });

  it("foreign-shop session: returns 404 (no existence leak, no state mutation)", async () => {
    const shopA = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const shopB = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const otherDrop = await makeDrop(prisma, shopB.id, { state: "PROCESSING" });
    await makeAsset(prisma, otherDrop.id, { pipelineStatus: "BOUND" });

    // shopA is the session caller, but they're addressing shopB's Drop.
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shopA.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.add-more-photos");
    const res = await action({
      request: postJson(otherDrop.id),
      params: { dropId: otherDrop.id },
      context: {},
    } as unknown as Parameters<typeof action>[0]);

    expect(res.status).toBe(404);

    const reloaded = await prisma.drop.findUniqueOrThrow({
      where: { id: otherDrop.id },
    });
    expect(reloaded.state).toBe("PROCESSING");
  });

  it("redirects for shop with subscriptionStatus NONE (guard)", async () => {
    const shop = await makeShop(prisma, { subscriptionStatus: "NONE" });
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });

    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: shop.shopifyDomain },
    });

    const { action } = await import("../app.api.drops.$dropId.add-more-photos");

    await expect(
      action({
        request: postJson(drop.id),
        params: { dropId: drop.id },
        context: {},
      } as unknown as Parameters<typeof action>[0]),
    ).rejects.toMatchObject({ status: 302 });
  });
});
