// Signed channel token for the Processing-screen SSE stream (issue #16).
//
// Why this exists: the SSE endpoint is hit by a native EventSource, which can't
// send the App Bridge Authorization header. authenticate.admin treats any
// header-less request as a "document request" and 302-bounces it to the App
// Bridge auth flow (it rejects on the missing shop/host query params before it
// would ever read an id_token, and a Shopify session token expires after 60s
// anyway — too short for a long-lived stream). So instead of leaning on the
// Shopify session flow, an ALREADY-authenticated route (the channel-token
// endpoint) mints this self-contained token, and the SSE endpoint verifies it
// directly. The token is scoped to one Drop + shop and short-lived.
//
// Format: base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload)).
// Keyed off SHOPIFY_API_SECRET, which the app already requires. This is not a
// Shopify/JWT token — it's a minimal internal MAC, verified with a
// constant-time compare.

import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_SECONDS = 10 * 60; // 10 min: comfortably longer than a token's
// reconnect window; the hook re-mints a fresh one before each (re)connect.

export interface ChannelTokenPayload {
  /** Drop this token authorizes streaming for. */
  readonly dropId: string;
  /** Shop domain that owns the Drop (the authenticated session's shop). */
  readonly shop: string;
  /** Unix epoch seconds at which the token expires. */
  readonly exp: number;
}

function secret(): string {
  const value = process.env.SHOPIFY_API_SECRET;
  if (!value) {
    throw new Error("SHOPIFY_API_SECRET is required to sign channel tokens");
  }
  return value;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(payloadSegment: string): string {
  return createHmac("sha256", secret()).update(payloadSegment).digest("base64url");
}

/**
 * Mint a short-lived signed token authorizing SSE access to one Drop's events.
 * Call only from an already-authenticated context (where `shop` is trusted).
 */
export function signChannelToken(args: {
  dropId: string;
  shop: string;
  ttlSeconds?: number;
}): string {
  const payload: ChannelTokenPayload = {
    dropId: args.dropId,
    shop: args.shop,
    exp: Math.floor(Date.now() / 1000) + (args.ttlSeconds ?? DEFAULT_TTL_SECONDS),
  };
  const payloadSegment = b64url(JSON.stringify(payload));
  return `${payloadSegment}.${sign(payloadSegment)}`;
}

/**
 * Verify a channel token. Returns the payload if the signature is valid and the
 * token has not expired; returns null otherwise (malformed, bad signature, or
 * expired). Never throws on bad input — callers map null to a 401.
 */
export function verifyChannelToken(token: string): ChannelTokenPayload | null {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadSegment = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);

  const expectedSig = sign(payloadSegment);
  // Constant-time compare; bail if lengths differ (timingSafeEqual throws then).
  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: ChannelTokenPayload;
  try {
    payload = JSON.parse(
      Buffer.from(payloadSegment, "base64url").toString("utf8"),
    ) as ChannelTokenPayload;
  } catch {
    return null;
  }
  if (
    typeof payload.dropId !== "string" ||
    typeof payload.shop !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}
