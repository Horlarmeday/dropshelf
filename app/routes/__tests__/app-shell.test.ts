// App-shell route smoke tests.
//
// Per the issue #3 TDD plan (band: tdd:test-after), these tests lock the
// non-trivial loader behavior — auth required at the parent boundary,
// redirect on unauthenticated requests, all three top-nav routes resolve —
// without asserting on layout. Layout/copy verification is the human
// click-through gap surfaced in the PR.
//
// The auth boundary is `app/routes/app.tsx`. The /help child loader returns
// null and relies on the parent. The Drops home loader (`app._index` /
// `app.drops._index`) re-calls `authenticate.admin` as of #20 — it needs the
// shop to query the in-progress/recent Drop split — and the /settings loader
// does the same as of #21 to resolve the shop's brand-canvas config (both
// mirror the wizard step loaders, which also re-auth). Full coverage of those
// flows lives in app._index.integration.test.ts and brandCanvas's suite.

import { describe, it, expect, vi, beforeEach } from "vitest";

const authenticateAdmin = vi.fn();

vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

// Mock db.server so this stays a unit test. The /app loader now upserts a
// Shop row and consults requireActiveSubscription; integration coverage for
// that flow lives in the requireActiveSubscription integration suite.
vi.mock("../../db.server", () => {
  // The /app/settings loader (#22) builds a PrismaCreditTransactionRepository to
  // compute the live overage panel; the repo calls client.$extends and reads the
  // ledger. Stub both so this stays a unit test (the real flow is covered by the
  // settings plan-billing integration suite).
  const db: Record<string, unknown> = {
    shop: {
      upsert: vi.fn(async () => ({
        id: "shop-1",
        shopifyDomain: "example.myshopify.com",
        subscriptionStatus: "ACTIVE",
      })),
      findUniqueOrThrow: vi.fn(async () => ({
        id: "shop-1",
        shopifyDomain: "example.myshopify.com",
        subscriptionStatus: "ACTIVE",
        planTier: "STARTER",
        creditBalanceCache: 0,
        currentPeriodEnd: null,
        scheduledPlanTier: null,
        brandCanvasHex: null,
        brandCanvasR2Key: null,
      })),
    },
    creditTransaction: {
      findMany: vi.fn(async () => []),
    },
    // The Drops home loader (#20) splits the shop's Drops and batches the
    // needsReview / progress / photo enrichment. With no Drops every query
    // returns empty → isEmpty: true.
    drop: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
    binding: { groupBy: vi.fn(async () => []) },
    asset: {
      groupBy: vi.fn(async () => []),
      // The /app/settings loader (#21) queries the most-recent processed asset
      // for the live-preview sample subject; none here → null → the loader
      // uses the bundled fallback illustration.
      findFirst: vi.fn(async () => null),
    },
  };
  // PrismaCreditTransactionRepository calls client.$extends and expects the
  // extended client to expose the same model methods — return the same stub.
  db.$extends = vi.fn(() => db);
  return { default: db };
});

const buildRequest = (path: string) =>
  new Request(`https://example.myshopify.com${path}`);

describe("app shell loader", () => {
  beforeEach(() => {
    authenticateAdmin.mockReset();
  });

  it("returns shop context when authenticated", async () => {
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: "example.myshopify.com" },
    });

    // eslint-disable-next-line no-undef
    process.env.SHOPIFY_API_KEY = "test-api-key";

    const { loader } = await import("../app");
    const result = await loader({
      request: buildRequest("/app"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);

    expect(result).toEqual({
      apiKey: "test-api-key",
      shopDomain: "example.myshopify.com",
      skipTrialBanner: null,
    });
  });

  it("propagates the auth redirect Response thrown by authenticate.admin", async () => {
    // Under managed installation + token exchange, authenticate.admin throws a
    // Response that App Bridge follows to re-acquire a session token. The
    // exact Location is an SDK implementation detail; we lock in only that
    // the loader does not swallow the redirect.
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { Location: "/auth/session-token" },
    });
    authenticateAdmin.mockImplementationOnce(() => {
      throw redirectResponse;
    });

    const { loader } = await import("../app");

    try {
      await loader({
        request: buildRequest("/app"),
        params: {},
        context: {},
      } as Parameters<typeof loader>[0]);
      throw new Error("loader should have thrown a redirect response");
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(Response);
      const response = thrown as Response;
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/auth/session-token");
    }
  });
});

describe("top-nav route loaders", () => {
  beforeEach(() => {
    authenticateAdmin.mockReset();
  });

  it("/app renders the same loader as /app/drops (no server-side redirect)", async () => {
    // A server-side redirect /app -> /app/drops would drop the document
    // request's session-token query params and bounce the second request
    // through the SDK's login path. /app re-exports the Drops loader so
    // the canonical URL works without that hop.
    const indexModule = await import("../app._index");
    const dropsModule = await import("../app.drops._index");

    expect(indexModule.loader).toBe(dropsModule.loader);
    expect(indexModule.default).toBe(dropsModule.default);
  });

  it("/app/drops loader authenticates and returns the home split (#20)", async () => {
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: "example.myshopify.com" },
    });
    const { loader } = await import("../app.drops._index");
    const result = await loader({
      request: buildRequest("/app/drops"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(authenticateAdmin).toHaveBeenCalled();
    expect(result).toMatchObject({ isEmpty: true, inProgress: [], recent: [] });
  });

  it("/app/settings loader re-auths and returns the brand-canvas config (#21)", async () => {
    // As of #21 the Settings loader resolves shop-scoped canvas config, so it
    // re-calls authenticate.admin — same pattern as the Drops home loader (#20)
    // and the wizard step loaders. The parent app.tsx is still the shell
    // boundary; re-authing here is how a child loader gets `session.shop`.
    authenticateAdmin.mockResolvedValueOnce({
      session: { shop: "example.myshopify.com" },
    });
    const { loader } = await import("../app.settings._index");
    const result = await loader({
      request: buildRequest("/app/settings"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(authenticateAdmin).toHaveBeenCalled();
    // Shop has no canvas fields set → default #ffffff solid; no processed asset
    // → the bundled sample-subject fallback URL. As of #22 the brand-canvas
    // block is nested under `brandCanvas` alongside the new `planBilling` block.
    expect(result).toMatchObject({
      brandCanvas: {
        kind: "hex",
        hex: "#ffffff",
        textureUrl: null,
      },
    });
  });

  it("/app/help loader resolves without calling authenticate.admin", async () => {
    const { loader } = await import("../app.help._index");
    const result = await loader();
    expect(result).toBeNull();
    expect(authenticateAdmin).not.toHaveBeenCalled();
  });
});

describe("public index route", () => {
  it("forwards a request with ?shop= into /app", async () => {
    const { loader } = await import("../_index/route");

    try {
      await loader({
        request: new Request(
          "https://app.dropshelf.io/?shop=example.myshopify.com&host=abc",
        ),
        params: {},
        context: {},
      } as Parameters<typeof loader>[0]);
      throw new Error("loader should have thrown a redirect response");
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(Response);
      const response = thrown as Response;
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(
        "/app?shop=example.myshopify.com&host=abc",
      );
    }
  });

  it("redirects to the App Store listing when there is no shop param", async () => {
    const { loader } = await import("../_index/route");

    try {
      await loader({
        request: new Request("https://app.dropshelf.io/"),
        params: {},
        context: {},
      } as Parameters<typeof loader>[0]);
      throw new Error("loader should have thrown a redirect response");
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(Response);
      const response = thrown as Response;
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("https://apps.shopify.com");
    }
  });
});
