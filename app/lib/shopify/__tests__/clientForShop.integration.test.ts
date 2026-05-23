// Integration tests for the `clientForShop(shopId)` Shopify Admin client
// factory (issue #14). Real Postgres for `Session` storage; the GraphQL
// transport is a fixture-driven fake injected through the factory's test seam
// (`__transport`). We never mock the factory itself — its job is to assemble a
// correct client (token, headers, endpoint, throttle, retry, redaction), and
// that assembly is exactly what these tests exercise.
//
// The transport fake stands in for the network layer only. Each test pushes
// shaped responses (or errors) onto a queue and asserts on the captured
// requests (URL, headers, body) and the client's observable behavior.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import {
  clientForShop,
  MissingShopAuthError,
  THROTTLE_SAFETY_MARGIN,
  type ShopifyTransport,
  type ShopifyTransportRequest,
  type ShopifyTransportResponse,
} from "../../shopify-client";
import { makeShop } from "../../test/factories";

// ─────────────────────────────────────────────────────────────────────────
// Fixture-driven fake transport
// ─────────────────────────────────────────────────────────────────────────

interface ScriptedResponse {
  // HTTP-level status the transport reports (200 success, 5xx/4xx errors).
  status: number;
  // GraphQL JSON body the transport returns for a 200.
  body?: unknown;
}

function makeFakeTransport(): {
  transport: ShopifyTransport;
  requests: ShopifyTransportRequest[];
  push: (...responses: ScriptedResponse[]) => void;
} {
  const requests: ShopifyTransportRequest[] = [];
  const queue: ScriptedResponse[] = [];

  const transport: ShopifyTransport = async (
    req: ShopifyTransportRequest,
  ): Promise<ShopifyTransportResponse> => {
    requests.push(req);
    const scripted = queue.shift();
    if (!scripted) {
      throw new Error("fake transport: no scripted response queued");
    }
    return {
      status: scripted.status,
      json: scripted.body ?? {},
    };
  };

  return {
    transport,
    requests,
    push: (...responses) => queue.push(...responses),
  };
}

// A successful GraphQL response with a generous throttle bucket so the
// throttle middleware never waits unless a test asks it to.
function okResponse(data: unknown, throttle?: Partial<ThrottleStatus>): ScriptedResponse {
  return {
    status: 200,
    body: {
      data,
      extensions: {
        cost: {
          requestedQueryCost: 10,
          actualQueryCost: 10,
          throttleStatus: {
            maximumAvailable: 1000,
            currentlyAvailable: 1000,
            restoreRate: 50,
            ...throttle,
          },
        },
      },
    },
  };
}

interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

// ─────────────────────────────────────────────────────────────────────────
// Shared DB lifecycle
// ─────────────────────────────────────────────────────────────────────────

const prisma = new PrismaClient();
const createdShopIds: string[] = [];
const createdSessionIds: string[] = [];

async function seedShop(domain?: string): Promise<{ shopId: string; shopifyDomain: string }> {
  const shop = await makeShop(prisma, domain ? { shopifyDomain: domain } : {});
  createdShopIds.push(shop.id);
  return { shopId: shop.id, shopifyDomain: shop.shopifyDomain };
}

async function seedSession(
  shopifyDomain: string,
  overrides: { accessToken?: string; expires?: Date | null; refreshToken?: string | null; refreshTokenExpires?: Date | null; isOnline?: boolean } = {},
): Promise<string> {
  const id = `offline_${shopifyDomain}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  await prisma.session.create({
    data: {
      id,
      shop: shopifyDomain,
      state: "",
      isOnline: overrides.isOnline ?? false,
      accessToken: overrides.accessToken ?? "shpat_test_abc",
      expires: overrides.expires ?? null,
      refreshToken: overrides.refreshToken ?? null,
      refreshTokenExpires: overrides.refreshTokenExpires ?? null,
      scope: "write_products",
    },
  });
  createdSessionIds.push(id);
  return id;
}

beforeEach(() => {
  createdShopIds.length = 0;
  createdSessionIds.length = 0;
});

afterEach(async () => {
  if (createdSessionIds.length > 0) {
    await prisma.session.deleteMany({ where: { id: { in: createdSessionIds } } });
  }
  if (createdShopIds.length > 0) {
    await prisma.shop.deleteMany({ where: { id: { in: createdShopIds } } });
  }
  vi.restoreAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────

describe("clientForShop — token + headers + endpoint", () => {
  it("reads the offline access token and attaches it as X-Shopify-Access-Token", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain, { accessToken: "shpat_test_abc", expires: null });

    const { transport, requests, push } = makeFakeTransport();
    push(okResponse({ shop: { id: "gid://shopify/Shop/1" } }));

    const client = await clientForShop(shopId, { __transport: transport });
    await client.query("query { shop { id } }");

    expect(requests).toHaveLength(1);
    expect(requests[0].headers["X-Shopify-Access-Token"]).toBe("shpat_test_abc");
  });

  it("targets the shop's shopifyDomain in the endpoint URL", async () => {
    const { shopId } = await seedShop("cool-merch.myshopify.com");
    await seedSession("cool-merch.myshopify.com", { accessToken: "shpat_test_dom" });

    const { transport, requests, push } = makeFakeTransport();
    push(okResponse({ shop: { id: "gid://shopify/Shop/1" } }));

    const client = await clientForShop(shopId, { __transport: transport });
    await client.query("query { shop { id } }");

    expect(requests[0].url).toContain("https://cool-merch.myshopify.com/admin/api/");
    expect(requests[0].url).toContain("/graphql.json");
  });
});

describe("clientForShop — auth error branches", () => {
  it("throws MissingShopAuthError(no_session) when no Session row exists", async () => {
    const { shopId } = await seedShop();
    const { transport } = makeFakeTransport();

    await expect(clientForShop(shopId, { __transport: transport })).rejects.toMatchObject({
      name: "MissingShopAuthError",
      reason: "no_session",
      shopId,
    });
  });

  it("throws MissingShopAuthError(token_expired) when expired with no refresh token", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain, {
      accessToken: "shpat_test_stale",
      expires: new Date(Date.now() - 60_000),
      refreshToken: null,
    });
    const { transport } = makeFakeTransport();

    await expect(clientForShop(shopId, { __transport: transport })).rejects.toMatchObject({
      name: "MissingShopAuthError",
      reason: "token_expired",
    });
  });

  it("refreshes an expired token and persists the new token + expires", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    const sessionId = await seedSession(shopifyDomain, {
      accessToken: "shpat_test_old",
      expires: new Date(Date.now() - 60_000),
      refreshToken: "refresh_good",
      refreshTokenExpires: new Date(Date.now() + 3_600_000),
    });

    const { transport, requests, push } = makeFakeTransport();
    // The refresh transport returns a fresh token; the subsequent query uses it.
    const refresh = vi.fn(async () => ({
      accessToken: "shpat_test_fresh",
      expires: new Date(Date.now() + 3_600_000),
    }));
    push(okResponse({ shop: { id: "gid://shopify/Shop/1" } }));

    const client = await clientForShop(shopId, { __transport: transport, __refresh: refresh });
    await client.query("query { shop { id } }");

    expect(refresh).toHaveBeenCalledOnce();
    expect(requests[0].headers["X-Shopify-Access-Token"]).toBe("shpat_test_fresh");

    const updated = await prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(updated.accessToken).toBe("shpat_test_fresh");
    expect(updated.expires).not.toBeNull();
    expect(updated.expires!.getTime()).toBeGreaterThan(Date.now());
  });

  it("throws MissingShopAuthError(refresh_failed) when the refresh transport rejects", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain, {
      accessToken: "shpat_test_old",
      expires: new Date(Date.now() - 60_000),
      refreshToken: "refresh_bad",
      refreshTokenExpires: new Date(Date.now() + 3_600_000),
    });

    const { transport } = makeFakeTransport();
    const refresh = vi.fn(async () => {
      throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
    });

    await expect(
      clientForShop(shopId, { __transport: transport, __refresh: refresh }),
    ).rejects.toMatchObject({
      name: "MissingShopAuthError",
      reason: "refresh_failed",
    });
  });
});

describe("clientForShop — cost-aware throttle middleware", () => {
  it("waits when currentlyAvailable falls below the safety margin", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain);

    const { transport, push } = makeFakeTransport();
    // First call returns a depleted bucket: 50 available, restoreRate 50/s.
    // safetyMargin default 100; estimatedCost 10 → must wait
    // (100 + 10 - 50) / 50 = 1.2s before the second call.
    push(
      okResponse({ a: 1 }, { currentlyAvailable: 50, restoreRate: 50 }),
      okResponse({ b: 2 }, { currentlyAvailable: 1000, restoreRate: 50 }),
    );

    const client = await clientForShop(shopId, { __transport: transport });
    await client.query("query { a }");

    const start = Date.now();
    const res = await client.query<{ b: number }>("query { b }");
    const elapsed = Date.now() - start;

    expect(elapsed).toBeGreaterThanOrEqual(1_000);
    expect(res.data).toEqual({ b: 2 });
  });

  it("keeps throttle state independent per shop", async () => {
    const a = await seedShop();
    await seedSession(a.shopifyDomain);
    const b = await seedShop();
    await seedSession(b.shopifyDomain);

    const tA = makeFakeTransport();
    const tB = makeFakeTransport();
    // Shop A depletes its bucket; Shop B's bucket is full and must not wait.
    tA.push(okResponse({ a: 1 }, { currentlyAvailable: 50, restoreRate: 50 }));
    tB.push(
      okResponse({ b: 1 }, { currentlyAvailable: 1000, restoreRate: 50 }),
      okResponse({ b: 2 }, { currentlyAvailable: 1000, restoreRate: 50 }),
    );

    const clientA = await clientForShop(a.shopId, { __transport: tA.transport });
    const clientB = await clientForShop(b.shopId, { __transport: tB.transport });

    await clientA.query("query { a }");

    const start = Date.now();
    await clientB.query("query { b }");
    await clientB.query("query { b }");
    const elapsed = Date.now() - start;

    // Shop B never saw a depleted bucket, so it must not inherit A's wait.
    expect(elapsed).toBeLessThan(1_000);
  });

  it("exports a THROTTLE_SAFETY_MARGIN of 100", () => {
    expect(THROTTLE_SAFETY_MARGIN).toBe(100);
  });
});

describe("clientForShop — retry middleware", () => {
  it("retries a transient 5xx and returns the eventual success", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain);

    const { transport, requests, push } = makeFakeTransport();
    push({ status: 500, body: { errors: [{ message: "boom" }] } });
    push(okResponse({ ok: true }));

    const client = await clientForShop(shopId, { __transport: transport });
    const res = await client.query<{ ok: boolean }>("query { ok }");

    expect(res.data).toEqual({ ok: true });
    expect(requests).toHaveLength(2);
  });

  it("retries on a THROTTLED GraphQL userError and succeeds on the retry", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain);

    const { transport, requests, push } = makeFakeTransport();
    push({
      status: 200,
      body: {
        data: { productUpdate: { userErrors: [{ code: "THROTTLED", message: "throttled" }] } },
      },
    });
    push(okResponse({ productUpdate: { userErrors: [] } }));

    const client = await clientForShop(shopId, { __transport: transport });
    const res = await client.mutate<{ productUpdate: { userErrors: unknown[] } }>(
      "mutation { productUpdate { userErrors { code } } }",
    );

    expect(requests).toHaveLength(2);
    expect(res.data.productUpdate.userErrors).toEqual([]);
  });

  it("does not retry a permanent 4xx and surfaces the error", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain);

    const { transport, requests, push } = makeFakeTransport();
    push({ status: 401, body: { errors: [{ message: "Unauthorized" }] } });

    const client = await clientForShop(shopId, { __transport: transport });

    await expect(client.query("query { a }")).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });
});

describe("clientForShop — token redaction in logs", () => {
  it("never writes the access token to the structured log", async () => {
    const { shopId, shopifyDomain } = await seedShop();
    await seedSession(shopifyDomain, { accessToken: "shpat_test_SECRET_LEAK" });

    const captured: string[] = [];
    const log = vi.fn((line: string) => {
      captured.push(line);
    });

    const { transport, push } = makeFakeTransport();
    push(okResponse({ shop: { id: "gid://shopify/Shop/1" } }));

    const client = await clientForShop(shopId, { __transport: transport, __log: log });
    await client.query("query { shop { id } }");

    const all = captured.join("\n");
    expect(all).not.toContain("shpat_test_SECRET_LEAK");
    expect(all).not.toContain("shpat_test_");
  });
});
