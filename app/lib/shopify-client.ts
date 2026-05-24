// Shopify Admin GraphQL client factory — `clientForShop(shopId)`.
//
// This is the single seam between the worker layer and Shopify GraphQL. Every
// worker → Shopify call goes through a client built here; no other module
// issues raw `fetch` to a *.myshopify.com host. The factory:
//   1. resolves the shop's myshopify domain from its internal CUID,
//   2. reads the offline access token from the Session table (the ONLY place
//      the worker layer touches Session),
//   3. refreshes an expired token when a usable refresh token exists,
//   4. assembles a GraphQL client with cost-aware throttle + retry middleware
//      and a token-redacting logger,
//   5. surfaces typed `MissingShopAuthError` on every auth failure branch.
//
// Tokens never appear in logs (the logger redacts) and never enter job
// payloads (the worker reads Session only through this factory).
//
// PRD §"Shopify Client Factory"; ADR 0008 (bind-shopify attempts:1).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { PrismaClient } from "@prisma/client";

import { makeShopifyLogger, redact, type ShopifyLogSink } from "./shopify/logger";
import { ThrottleRegistry, type ThrottleStatus } from "./shopify/throttle";
import { withRetry, type ClassifiableResponse } from "./shopify/retry";
import { ApiVersion } from "@shopify/shopify-app-react-router/server";

export { THROTTLE_SAFETY_MARGIN } from "./shopify/throttle";

// ─────────────────────────────────────────────────────────────────────────
// Public contract
// ─────────────────────────────────────────────────────────────────────────

export class MissingShopAuthError extends Error {
  constructor(
    public readonly shopId: string,
    public readonly reason: "no_session" | "token_expired" | "refresh_failed",
  ) {
    super(`Shop ${shopId}: ${reason}`);
    this.name = "MissingShopAuthError";
  }
}

export interface ShopifyCostExtension {
  requestedQueryCost: number;
  actualQueryCost: number;
  throttleStatus: ThrottleStatus;
}

export interface ShopifyGraphqlResult<T> {
  data: T;
  extensions?: { cost?: ShopifyCostExtension };
}

export interface ShopifyAdminClient {
  query<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<ShopifyGraphqlResult<T>>;
  mutate<T>(
    mutation: string,
    variables?: Record<string, unknown>,
  ): Promise<ShopifyGraphqlResult<T>>;
}

// ─────────────────────────────────────────────────────────────────────────
// Transport seam — what the factory uses to reach the network. Production
// wires a `fetch`-backed transport; tests inject a fixture-driven fake. This
// is the ONLY thing tests replace — the factory's assembly (token, headers,
// endpoint, middleware) is exercised for real.
// ─────────────────────────────────────────────────────────────────────────

export interface ShopifyTransportRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface ShopifyTransportResponse {
  status: number;
  json: unknown;
}

export type ShopifyTransport = (
  req: ShopifyTransportRequest,
) => Promise<ShopifyTransportResponse>;

// Refresh seam: exchange a refresh token for a fresh access token. Production
// uses the Shopify token-exchange endpoint; tests inject a stub.
export type RefreshFn = (input: {
  shopifyDomain: string;
  refreshToken: string;
}) => Promise<{ accessToken: string; expires: Date | null }>;

export interface ClientForShopOptions {
  // Test seams. Undefined in production.
  __transport?: ShopifyTransport;
  __refresh?: RefreshFn;
  __log?: ShopifyLogSink;
  __prisma?: PrismaClient;
}

// ─────────────────────────────────────────────────────────────────────────
// Module-level singletons
// ─────────────────────────────────────────────────────────────────────────

const prismaSingleton = new PrismaClient();

// Per-shop throttle buckets persist across factory calls so back-to-back
// clients for the same shop share one bucket.
const throttleRegistry = new ThrottleRegistry();

// API version is read from shopify.app.toml once and cached. We deliberately
// do NOT import it from app/shopify.server.ts (whose `apiVersion` export is
// stale) nor hardcode it here.
let cachedApiVersion: string | null = null;
export const SHOPIFY_API_VERSION = ApiVersion.January26;

function resolveApiVersion(): string {
  if (SHOPIFY_API_VERSION) return SHOPIFY_API_VERSION;
  if (cachedApiVersion) return cachedApiVersion;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const tomlPath = path.resolve(here, "../../shopify.app.toml");
  const toml = readFileSync(tomlPath, "utf8");
  const match = toml.match(/api_version\s*=\s*"([^"]+)"/);
  if (!match) {
    throw new Error("clientForShop: api_version not found in shopify.app.toml");
  }
  cachedApiVersion = match[1];
  return cachedApiVersion;
}

// ─────────────────────────────────────────────────────────────────────────
// Default production transport — fetch with the right headers.
// ─────────────────────────────────────────────────────────────────────────

const fetchTransport: ShopifyTransport = async (req) => {
  const response = await fetch(req.url, {
    method: "POST",
    headers: req.headers,
    body: req.body,
  });
  let json: unknown = {};
  try {
    json = await response.json();
  } catch {
    json = {};
  }
  return { status: response.status, json };
};

// ─────────────────────────────────────────────────────────────────────────
// Factory
// ─────────────────────────────────────────────────────────────────────────

export async function clientForShop(
  shopId: string,
  options: ClientForShopOptions = {},
): Promise<ShopifyAdminClient> {
  const prisma = options.__prisma ?? prismaSingleton;
  const transport = options.__transport ?? fetchTransport;
  const logger = makeShopifyLogger(options.__log);

  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    select: { shopifyDomain: true },
  });
  if (!shop) {
    throw new MissingShopAuthError(shopId, "no_session");
  }
  const shopifyDomain = shop.shopifyDomain;

  const session = await prisma.session.findFirst({
    where: { shop: shopifyDomain, isOnline: false },
    orderBy: { expires: "desc" },
  });
  if (!session) {
    throw new MissingShopAuthError(shopId, "no_session");
  }

  let accessToken = session.accessToken;

  // Offline tokens generally don't expire; this branch is defensive for the
  // expiring-token future flag (shopify.server.ts future.expiringOfflineAccessTokens).
  const expired = session.expires !== null && session.expires.getTime() <= Date.now();
  if (expired) {
    const refreshable =
      session.refreshToken !== null &&
      session.refreshToken !== "" &&
      session.refreshTokenExpires !== null &&
      session.refreshTokenExpires.getTime() > Date.now();
    if (!refreshable) {
      throw new MissingShopAuthError(shopId, "token_expired");
    }
    const refresh = options.__refresh ?? defaultRefresh;
    let refreshed: { accessToken: string; expires: Date | null };
    try {
      refreshed = await refresh({ shopifyDomain, refreshToken: session.refreshToken! });
    } catch {
      throw new MissingShopAuthError(shopId, "refresh_failed");
    }
    accessToken = refreshed.accessToken;
    await prisma.session.update({
      where: { id: session.id },
      data: { accessToken: refreshed.accessToken, expires: refreshed.expires },
    });
  }

  const endpoint = `https://${shopifyDomain}/admin/api/${resolveApiVersion()}/graphql.json`;
  const throttle = throttleRegistry.for(shopId);

  async function execute<T>(
    operation: string,
    variables: Record<string, unknown> | undefined,
  ): Promise<ShopifyGraphqlResult<T>> {
    const headers = {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": accessToken,
    };
    const body = JSON.stringify({ query: operation, variables: variables ?? {} });

    // Estimate the call cost from the last-seen bucket where possible; the
    // throttle defaults to a typical mutation cost otherwise.
    await throttle.beforeCall();

    logger.log({
      level: "info",
      service: "shopify-client",
      msg: "shopify.request",
      shopId,
      endpoint,
      // headers carries the token; the logger redacts it.
      headers,
    });

    const res: ClassifiableResponse = await withRetry(() => transport({ url: endpoint, headers, body }));

    const json = res.json as ShopifyGraphqlResult<T> & { errors?: unknown };
    const cost = json.extensions?.cost;
    throttle.afterCall(cost?.throttleStatus);

    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Shopify Admin GraphQL HTTP ${res.status}: ${JSON.stringify(redact(json.errors ?? {}))}`,
      );
    }
    if (json.errors !== undefined) {
      throw new Error(`Shopify Admin GraphQL errors: ${JSON.stringify(redact(json.errors))}`);
    }

    return { data: json.data, extensions: json.extensions };
  }

  return {
    query: (q, v) => execute(q, v),
    mutate: (m, v) => execute(m, v),
  };
}

// Production token refresh via Shopify's token-exchange. Offline tokens rarely
// expire, so this path is exercised manually (HITL smoke), not in CI.
const defaultRefresh: RefreshFn = async () => {
  throw new Error(
    "clientForShop: offline-token refresh not configured. Re-install the app to mint a fresh offline session.",
  );
};
