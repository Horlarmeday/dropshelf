// App-shell route smoke tests.
//
// Per the issue #3 TDD plan (band: tdd:test-after), these tests lock the
// non-trivial loader behavior — auth required, redirect on unauthenticated
// requests, all three top-nav routes resolve — without asserting on layout.
// Layout/copy verification is the human click-through gap surfaced in the PR.

import { describe, it, expect, vi, beforeEach } from "vitest";

const authenticateAdmin = vi.fn();

vi.mock("../../shopify.server", () => ({
  authenticate: {
    admin: (request: Request) => authenticateAdmin(request),
  },
}));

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
    });
  });

  it("propagates the Shopify auth redirect when unauthenticated", async () => {
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { Location: "/auth/login?shop=example.myshopify.com" },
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
      expect(response.headers.get("Location")).toBe(
        "/auth/login?shop=example.myshopify.com",
      );
    }
  });
});

describe("top-nav route loaders", () => {
  beforeEach(() => {
    authenticateAdmin.mockReset();
    authenticateAdmin.mockResolvedValue({
      session: { shop: "example.myshopify.com" },
    });
  });

  it("/app redirects to /app/drops", async () => {
    const { loader } = await import("../app._index");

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
      expect(response.headers.get("Location")).toBe("/app/drops");
    }
  });

  it("/app/drops loader resolves when authenticated", async () => {
    const { loader } = await import("../app.drops._index");
    const result = await loader({
      request: buildRequest("/app/drops"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(result).toBeNull();
  });

  it("/app/settings loader resolves when authenticated", async () => {
    const { loader } = await import("../app.settings._index");
    const result = await loader({
      request: buildRequest("/app/settings"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(result).toBeNull();
  });

  it("/app/help loader resolves when authenticated", async () => {
    const { loader } = await import("../app.help._index");
    const result = await loader({
      request: buildRequest("/app/help"),
      params: {},
      context: {},
    } as Parameters<typeof loader>[0]);
    expect(result).toBeNull();
  });
});
