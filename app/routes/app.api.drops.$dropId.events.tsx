// GET /app/api/drops/:dropId/events — SSE progress channel (issue #16).
//
// A React Router loader returning a text/event-stream Response. The stream:
//   1. Sends an initial full-state snapshot on connect (one asset_update per
//      asset + a drop_state) so a reconnecting client resynchronizes without
//      replaying missed events — this is the reconnect strategy (full-state
//      refresh, not Last-Event-ID).
//   2. Subscribes to the Pipeline Progress Event Bus for this Drop and
//      translates each internal PipelineEvent into the wire shape via
//      app/lib/events/wire.ts, minting a signed processedUrl for the
//      BG_REMOVED event so the grid can swap the thumbnail.
//   3. Heartbeats with `: ping` comments so proxies don't drop the idle stream.
//   4. Unsubscribes + closes the dedicated Redis subscriber connection when the
//      browser disconnects (stream cancel), so no connection leaks per tab.
//
// Auth: a native EventSource can't set the App Bridge Authorization header, and
// authenticate.admin treats any header-less request as a "document request" —
// it rejects on the missing shop/host query params and 302-bounces to the App
// Bridge auth flow BEFORE it would ever read a session token from the URL (and
// a Shopify session token expires after 60s anyway, too short for a long stream).
// So this endpoint does NOT call authenticate.admin. Instead the client fetches
// a short-lived signed channel token from the (normally authenticated)
// channel-token route and passes it as `?token=`; here we verify that token's
// HMAC, expiry, and that it was minted for THIS Drop. A bad/expired/foreign
// token yields a clean 401 (not a 302), so EventSource fails predictably. We
// then confirm the token's shop owns the Drop and 404 otherwise — never leaking
// another shop's Drop existence, mirroring app.api.asset.$id.thumb-url.ts.

import type { LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";
import { verifyChannelToken } from "../lib/events/channelToken";
import { subscribe } from "../lib/events/bus";
import {
  carriesProcessedUrl,
  sseFrame,
  toWireEvent,
  type AssetUpdateWireEvent,
  type WireEvent,
} from "../lib/events/wire";
import type { PipelineEvent } from "../../worker/lib/events";
import { signGet } from "../lib/r2/storage";
import { logger } from "../lib/logger";

const THUMB_TTL_SECONDS = 60 * 60; // 1h, matches PRD / thumb-url.ts.
const DEFAULT_HEARTBEAT_MS = 15_000;

function heartbeatMs(): number {
  const raw = process.env.SSE_HEARTBEAT_MS;
  if (raw === undefined || raw === "") return DEFAULT_HEARTBEAT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_HEARTBEAT_MS;
}

export async function loader({ request, params }: LoaderFunctionArgs): Promise<Response> {
  const dropId = params.dropId;
  if (!dropId) {
    return new Response("drop id required", { status: 400 });
  }

  // Verify the signed channel token (see header note). Bad/expired/missing →
  // 401 so EventSource fails cleanly instead of following a 302 to HTML.
  const tokenParam = new URL(request.url).searchParams.get("token");
  const token = tokenParam ? verifyChannelToken(tokenParam) : null;
  if (!token || token.dropId !== dropId) {
    return new Response("unauthorized", { status: 401 });
  }

  const drop = await prisma.drop.findUnique({
    where: { id: dropId },
    select: {
      id: true,
      state: true,
      shop: { select: { shopifyDomain: true } },
      assets: {
        select: { id: true, pipelineStatus: true, r2KeyProcessed: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  // Don't leak existence to other shops: missing OR not-owned both 404. The
  // token's shop is trusted (it was minted by the authenticated channel-token
  // route), so we match it against the Drop's owner.
  if (!drop || drop.shop.shopifyDomain !== token.shop) {
    return new Response("drop not found", { status: 404 });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => Promise<void>) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const enqueue = (frame: string): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(frame));
        } catch {
          // Controller already closed (client gone mid-flush); ignore.
        }
      };

      // Live events are translated through a single serialized tail so frames
      // are enqueued in arrival order even though the BG_REMOVED translation
      // awaits an async R2 sign. Each event chains onto the previous one's
      // promise; without this, a slow async translation could be overtaken by
      // a later synchronous event and reorder the stream.
      let tail: Promise<void> = Promise.resolve();
      const translateAndEnqueue = async (event: PipelineEvent): Promise<void> => {
        const wire: WireEvent = toWireEvent(event);
        if (wire.type === "asset_update" && carriesProcessedUrl(event.type)) {
          const fresh = await prisma.asset.findUnique({
            where: { id: event.assetId },
            select: { r2KeyProcessed: true },
          });
          if (fresh?.r2KeyProcessed) {
            enqueue(
              sseFrame({
                ...wire,
                processedUrl: await signGet(fresh.r2KeyProcessed, {
                  ttlSeconds: THUMB_TTL_SECONDS,
                }),
              }),
            );
            return;
          }
        }
        enqueue(sseFrame(wire));
      };
      const onEvent = (event: PipelineEvent): void => {
        tail = tail
          .then(() => translateAndEnqueue(event))
          .catch((err: unknown) => {
            logger.warn({ err, dropId }, "sse: failed to translate/enqueue event");
          });
      };

      // 1. Subscribe to live events BEFORE sending the snapshot, so an event
      // that fires between the snapshot read and the subscription can't be
      // missed (the reconnect/full-state guarantee).
      unsubscribe = await subscribe(dropId, onEvent);

      // 2. Initial full-state snapshot. Sign a processed URL for any asset that
      // already has one so a reconnecting grid shows processed thumbnails
      // immediately. A live event for an asset arriving right after its
      // snapshot frame simply supersedes it client-side (latest-wins map).
      for (const asset of drop.assets) {
        const update: AssetUpdateWireEvent = {
          type: "asset_update",
          assetId: asset.id,
          pipelineStatus: asset.pipelineStatus,
          ...(asset.r2KeyProcessed
            ? { processedUrl: await signGet(asset.r2KeyProcessed, { ttlSeconds: THUMB_TTL_SECONDS }) }
            : {}),
        };
        enqueue(sseFrame(update));
      }
      enqueue(sseFrame({ type: "drop_state", state: drop.state }));

      // 3. Heartbeat to keep the connection alive through proxies.
      heartbeat = setInterval(() => enqueue(": ping\n\n"), heartbeatMs());

      // 4. Tear down when the client disconnects.
      request.signal.addEventListener("abort", () => {
        closed = true;
        void cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    async cancel() {
      await cleanup();
    },
  });

  async function cleanup(): Promise<void> {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (unsubscribe) {
      const close = unsubscribe;
      unsubscribe = null;
      await close();
    }
  }

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
