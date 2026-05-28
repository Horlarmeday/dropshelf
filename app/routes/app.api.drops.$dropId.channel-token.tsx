// GET /app/api/drops/:dropId/channel-token — issue #16.
//
// Mints a short-lived signed token authorizing the SSE progress stream for one
// Drop. This route IS reachable by authenticate.admin because the client calls
// it with App Bridge's patched `fetch`, which attaches the session-token
// Authorization header. The SSE endpoint itself can't use authenticate.admin
// (a native EventSource can't set that header, so the request 302-bounces), so
// the live-events hook fetches a token here first and passes it on the
// EventSource URL. See app/lib/events/channelToken.ts for the why.
//
// Auth + shop-ownership gated, mirroring app.api.drops.$dropId.email-when-done:
// the session's shop must own the Drop or we 404 (no existence leak).

import type { LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { signChannelToken } from "../lib/events/channelToken";

// Comfortably longer than a reconnect cycle; the hook re-mints before each
// (re)connect so a long-running Drop never streams with an expired token.
const CHANNEL_TOKEN_TTL_SECONDS = 10 * 60;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function loader({ request, params }: LoaderFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  const dropId = params.dropId;
  if (!dropId) {
    return json(400, { code: "missing_drop_id" });
  }

  const shop = await prisma.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });

  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true },
  });
  if (!drop) {
    // Don't leak existence to other shops.
    return json(404, { code: "drop_not_found" });
  }

  const token = signChannelToken({
    dropId: drop.id,
    shop: session.shop,
    ttlSeconds: CHANNEL_TOKEN_TTL_SECONDS,
  });

  return json(200, { token, expiresInSeconds: CHANNEL_TOKEN_TTL_SECONDS });
}
