// Integration tests for /app/drops/new/scope (loader + action).
//
// Mocks:
//   - authenticate.admin → returns a Shopify session with the test shop.
//   - The Shopify Admin GraphQL seam → injected fake ShopifyClient via the
//     route's exported `__test__setShopifyClientFactory` (see the route file
//     header for why we use a setter instead of vi.mock — the route can't
//     import @prisma/client transitively without breaking unit tests, so the
//     dependency injection is module-scoped and overrideable for tests).
//
// Cross-cutting:
//   - Loader with a foreign shop's dropId → 404 (we picked 404 over 403 to
//     avoid leaking existence; documented in PR).
//   - Loader with state !== DRAFT → renders read-only mode with a banner.
//   - Action with empty productGids → returns 400 (or renders the empty
//     error message). We assert non-302 + drop unchanged.

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createDraftDrop } from "../../lib/drops/createDraft";
import type { ShopifyClient } from "../../lib/shopify/variantSnapshot";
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

const PRODUCT_GIDS = [
  "gid://shopify/Product/1",
  "gid://shopify/Product/2",
];

const FAKE_ROWS = [
  { productId: PRODUCT_GIDS[0], variantId: "gid://shopify/ProductVariant/11", productTitle: "Hat", color: null,   size: "S", position: 1 },
  { productId: PRODUCT_GIDS[0], variantId: "gid://shopify/ProductVariant/12", productTitle: "Hat", color: null,   size: "M", position: 2 },
  { productId: PRODUCT_GIDS[1], variantId: "gid://shopify/ProductVariant/21", productTitle: "Tee", color: "Red",  size: "S", position: 1 },
  { productId: PRODUCT_GIDS[1], variantId: "gid://shopify/ProductVariant/22", productTitle: "Tee", color: "Blue", size: "M", position: 2 },
];

function fakeShopifyClient(rows = FAKE_ROWS): ShopifyClient {
  return {
    async fetchVariantSnapshot() {
      return rows;
    },
  };
}

describe("/app/drops/new/scope (integration)", () => {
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

  describe("loader", () => {
    it("returns the draft drop and an empty scopedProducts list for a fresh draft", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shop.shopifyDomain },
      });

      const { loader } = await import("../app.drops.new.scope");
      const result = await loader({
        request: new Request(`https://example.com/app/drops/new/scope?dropId=${draft.id}`),
        params: {},
        context: {},
      } as Parameters<typeof loader>[0]);

      // loader can return a Response or a plain object; in either case the
      // body must include the drop and the scoped-products list.
      const data = result instanceof Response ? await result.json() : result;
      expect(data.drop.id).toBe(draft.id);
      expect(data.drop.state).toBe("DRAFT");
      expect(data.scopedProducts).toEqual([]);
    });

    it("returns 404 when dropId belongs to another shop (do not leak existence)", async () => {
      const shopA = await makeShop(prisma);
      const shopB = await makeShop(prisma);
      const drop = await createDraftDrop({
        shopId: shopA.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shopB.shopifyDomain },
      });

      const { loader } = await import("../app.drops.new.scope");
      try {
        const result = await loader({
          request: new Request(`https://example.com/app/drops/new/scope?dropId=${drop.id}`),
          params: {},
          context: {},
        } as Parameters<typeof loader>[0]);
        // If loader returns a Response (rather than throws), it must be 404.
        expect(result instanceof Response).toBe(true);
        expect((result as Response).status).toBe(404);
      } catch (err) {
        expect(err).toBeInstanceOf(Response);
        expect((err as Response).status).toBe(404);
      }
    });

    it("renders read-only signal (isLocked=true) when the drop's state is not DRAFT", async () => {
      const shop = await makeShop(prisma);
      const scoped = await makeDrop(prisma, shop.id, {
        state: "SCOPED",
        scopedProductIds: PRODUCT_GIDS,
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shop.shopifyDomain },
      });

      const { loader } = await import("../app.drops.new.scope");
      const result = await loader({
        request: new Request(`https://example.com/app/drops/new/scope?dropId=${scoped.id}`),
        params: {},
        context: {},
      } as Parameters<typeof loader>[0]);
      const data = result instanceof Response ? await result.json() : result;
      expect(data.drop.state).toBe("SCOPED");
      expect(data.isLocked).toBe(true);
    });

    it("returns 400 when dropId query param is missing", async () => {
      const shop = await makeShop(prisma);
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shop.shopifyDomain },
      });

      const { loader } = await import("../app.drops.new.scope");
      try {
        const result = await loader({
          request: new Request(`https://example.com/app/drops/new/scope`),
          params: {},
          context: {},
        } as Parameters<typeof loader>[0]);
        expect(result instanceof Response).toBe(true);
        expect((result as Response).status).toBe(400);
      } catch (err) {
        expect(err).toBeInstanceOf(Response);
        expect((err as Response).status).toBe(400);
      }
    });
  });

  describe("action", () => {
    it("happy path: posts productGids, calls lockScope, redirects to /app/drops/new/upload?dropId=<id>", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shop.shopifyDomain, onlineAccessInfo: { associated_user: { id: 1 } } },
      });

      const mod = await import("../app.drops.new.scope");
      mod.__test__setShopifyClientFactory(() => fakeShopifyClient());
      const form = new FormData();
      form.set("dropId", draft.id);
      form.set("productGids", JSON.stringify(PRODUCT_GIDS));

      const res = await mod.action({
        request: new Request("https://example.com/app/drops/new/scope", {
          method: "POST",
          body: form,
        }),
        params: {},
        context: {},
      } as Parameters<typeof mod.action>[0]);

      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe(`/app/drops/new/upload?dropId=${draft.id}`);

      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: draft.id } });
      expect(reloaded.state).toBe("SCOPED");
      expect([...reloaded.scopedProductIds].sort()).toEqual([...PRODUCT_GIDS].sort());
      expect((reloaded.variantSnapshot as unknown[]).length).toBe(4);
    });

    it("conflict: posts a GID already in another shop's active drop → drop stays DRAFT, response is not 302", async () => {
      const shop = await makeShop(prisma);
      // Existing active drop in the SAME shop holds PRODUCT_GIDS[0].
      await makeDrop(prisma, shop.id, {
        state: "SCOPED",
        name: "Other drop",
        scopedProductIds: [PRODUCT_GIDS[0]],
      });
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shop.shopifyDomain, onlineAccessInfo: { associated_user: { id: 1 } } },
      });

      const mod = await import("../app.drops.new.scope");
      mod.__test__setShopifyClientFactory(() => fakeShopifyClient());
      const form = new FormData();
      form.set("dropId", draft.id);
      form.set("productGids", JSON.stringify(PRODUCT_GIDS));

      const res = await mod.action({
        request: new Request("https://example.com/app/drops/new/scope", {
          method: "POST",
          body: form,
        }),
        params: {},
        context: {},
      } as Parameters<typeof mod.action>[0]);

      expect(res.status).not.toBe(302);
      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: draft.id } });
      expect(reloaded.state).toBe("DRAFT");
      expect(reloaded.scopedProductIds).toEqual([]);
    });

    it("empty productGids: returns 400 (or non-302), drop stays DRAFT", async () => {
      const shop = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shop.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shop.shopifyDomain, onlineAccessInfo: { associated_user: { id: 1 } } },
      });

      const mod = await import("../app.drops.new.scope");
      mod.__test__setShopifyClientFactory(() => fakeShopifyClient());
      const form = new FormData();
      form.set("dropId", draft.id);
      form.set("productGids", JSON.stringify([]));

      const res = await mod.action({
        request: new Request("https://example.com/app/drops/new/scope", {
          method: "POST",
          body: form,
        }),
        params: {},
        context: {},
      } as Parameters<typeof mod.action>[0]);
      expect(res.status).not.toBe(302);
      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: draft.id } });
      expect(reloaded.state).toBe("DRAFT");
    });

    it("action that targets a foreign shop's dropId → 404, no mutation", async () => {
      const shopA = await makeShop(prisma);
      const shopB = await makeShop(prisma);
      const draft = await createDraftDrop({
        shopId: shopA.id,
        staffId: "staff",
        db: prisma,
        now: new Date(),
      });
      authenticateAdmin.mockResolvedValueOnce({
        session: { shop: shopB.shopifyDomain, onlineAccessInfo: { associated_user: { id: 1 } } },
      });

      const mod = await import("../app.drops.new.scope");
      mod.__test__setShopifyClientFactory(() => fakeShopifyClient());
      const form = new FormData();
      form.set("dropId", draft.id);
      form.set("productGids", JSON.stringify(PRODUCT_GIDS));

      const res = await mod.action({
        request: new Request("https://example.com/app/drops/new/scope", {
          method: "POST",
          body: form,
        }),
        params: {},
        context: {},
      } as Parameters<typeof mod.action>[0]);
      expect(res.status).toBe(404);
      const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: draft.id } });
      expect(reloaded.state).toBe("DRAFT");
    });
  });
});
