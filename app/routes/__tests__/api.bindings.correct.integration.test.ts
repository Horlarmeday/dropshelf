// Integration tests for the "Correct" path of the Review Queue mutation
// (issue #18). Per the issue's TDD plan this is a named file; per the
// implementation decision in the PR, Correct is FOLDED into the accept
// endpoint at /app/api/bindings/:bindingId/accept — a payload diff vs
// proposed_* drives reviewState = CORRECTED, no diff = ACCEPTED.
//
// This file exists for the TDD-plan paper trail and exercises the CORRECTED
// path under cases that the accept file doesn't fully cover:
//   - product + variant + role all change at once (multi-field diff)
//   - a Color chip edit arriving as a different variantShopifyId (the
//     'variant-encoded color' decision — no Binding.finalColor column)
//
// See app/routes/__tests__/api.bindings.accept.integration.test.ts for the
// single-field diff cases.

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
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

let prevRedisUrl: string | undefined;

function post(bindingId: string, body: Record<string, unknown>): Request {
  return new Request(`https://example.myshopify.com/app/api/bindings/${bindingId}/accept`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function invokeAccept(req: Request, bindingId: string) {
  const { action } = await import("../app.api.bindings.$bindingId.accept");
  return action({
    request: req,
    params: { bindingId },
    context: {},
  } as unknown as Parameters<typeof action>[0]);
}

describe("Correct path (folded into POST accept, issue #18)", () => {
  beforeAll(async () => {
    prevRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = TEST_REDIS_URL;
    await prisma.$connect();
  });

  afterAll(async () => {
    const { closeAll } = await import("../../lib/queues");
    await closeAll();
    await prisma.$disconnect();
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "Binding", "Asset", "Drop", "CreditTransaction", "AuditLog", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
    authenticateAdmin.mockReset();
    const { getQueue } = await import("../../lib/queues");
    await getQueue("bind-shopify").obliterate({ force: true });
  });

  async function seed() {
    const shop = await makeShop(prisma, { subscriptionStatus: "ACTIVE" });
    const drop = await makeDrop(prisma, shop.id, {
      state: "PROCESSING",
      scopedProductIds: ["gid://shopify/Product/P1", "gid://shopify/Product/P2"],
    });
    const asset = await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFIED" });
    const binding = await makeBinding(prisma, asset.id, {
      reviewState: "PENDING_REVIEW",
      proposedProductShopifyId: "gid://shopify/Product/P1",
      proposedVariantShopifyId: "gid://shopify/ProductVariant/V1",
      proposedRole: "HERO",
      proposedColor: "Sage",
      confidence: 0.4,
    });
    return { shop, drop, asset, binding };
  }

  it("multi-field diff (product + variant + role): all three final_* fields persisted, CORRECTED", async () => {
    const { shop, binding } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAccept(
      post(binding.id, {
        productShopifyId: "gid://shopify/Product/P2",
        variantShopifyId: "gid://shopify/ProductVariant/V99",
        role: "GALLERY",
      }),
      binding.id,
    );
    expect(res.status).toBe(200);

    const reloaded = await prisma.binding.findUniqueOrThrow({ where: { id: binding.id } });
    expect(reloaded.reviewState).toBe("CORRECTED");
    expect(reloaded.finalProductShopifyId).toBe("gid://shopify/Product/P2");
    expect(reloaded.finalVariantShopifyId).toBe("gid://shopify/ProductVariant/V99");
    expect(reloaded.finalRole).toBe("GALLERY");
  });

  it("Color chip edit arrives as a different variantShopifyId (variant-encoded color)", async () => {
    // Drop.variantSnapshot represents each variant as (productId, variantId,
    // color, size). The UI maps a Color dropdown change to the variant that
    // matches the new color. The endpoint sees only the new variantId and
    // CORRECTED falls out of the variant diff — no Binding.finalColor column
    // exists or is needed.
    const { shop, binding } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAccept(
      post(binding.id, { variantShopifyId: "gid://shopify/ProductVariant/V-cream" }),
      binding.id,
    );
    expect(res.status).toBe(200);

    const reloaded = await prisma.binding.findUniqueOrThrow({ where: { id: binding.id } });
    expect(reloaded.reviewState).toBe("CORRECTED");
    expect(reloaded.finalVariantShopifyId).toBe("gid://shopify/ProductVariant/V-cream");
  });

  it("identical payload (matches proposed_*): reviewState = ACCEPTED, not CORRECTED", async () => {
    // A defensive case: the UI sends back the proposed_* values verbatim
    // (e.g. the merchant opened+closed dropdowns but didn't change anything).
    // The diff check is strict equality against proposed_*, so this lands as
    // ACCEPTED — the user-facing distinction is preserved.
    const { shop, binding } = await seed();
    authenticateAdmin.mockResolvedValueOnce({ session: { shop: shop.shopifyDomain } });

    const res = await invokeAccept(
      post(binding.id, {
        productShopifyId: binding.proposedProductShopifyId ?? undefined,
        variantShopifyId: binding.proposedVariantShopifyId ?? undefined,
        role: binding.proposedRole ?? undefined,
      }),
      binding.id,
    );
    expect(res.status).toBe(200);

    const reloaded = await prisma.binding.findUniqueOrThrow({ where: { id: binding.id } });
    expect(reloaded.reviewState).toBe("ACCEPTED");
  });
});
