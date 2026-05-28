// Pipeline Progress Event Bus (issue #16).
//
// A typed pub/sub over Redis, keyed by dropId. The worker publishes per-asset
// state-change events (and a drop.state event on Drop completion); the SSE
// endpoint subscribes per Drop and streams the events to the browser.
//
// Channel scheme: `drop:events:<dropId>` — one channel per Drop, so a
// subscriber only sees events for the Drop it's watching (channel isolation).
//
// Connection model (mirrors the BullMQ guidance in app/lib/queues.ts):
//   - The publisher is a lazily-created module singleton reused across
//     publish() calls (a normal Redis connection can issue PUBLISH freely).
//   - Each subscribe() opens its OWN dedicated connection: an IORedis client
//     that has issued SUBSCRIBE enters subscriber mode and can no longer run
//     normal commands, so it must not be shared. The returned unsubscribe
//     closure quits that connection (no leaked connection per disconnected
//     browser). Neither connection is a BullMQ blocking connection.

import type IORedis from "ioredis";

import { buildRedisConnection } from "../queues";
import { logger } from "../logger";
import type { PipelineEvent } from "../../../worker/lib/events";

const CHANNEL_PREFIX = "drop:events:";

/** Channel name for a Drop's event stream. */
export function channelFor(dropId: string): string {
  return `${CHANNEL_PREFIX}${dropId}`;
}

export interface BusConnectionOptions {
  /** Override the Redis URL (tests point this at the :6380 test Redis). */
  readonly redisUrl?: string;
}

// Publisher connections are cached per resolved URL so repeated publish() calls
// reuse a single connection instead of opening one per event. The undefined key
// covers the default (REDIS_URL / fallback) connection.
const publishers = new Map<string, IORedis>();

function getPublisher(redisUrl?: string): IORedis {
  const key = redisUrl ?? "";
  let conn = publishers.get(key);
  if (!conn) {
    conn = buildRedisConnection(redisUrl);
    publishers.set(key, conn);
  }
  return conn;
}

/**
 * Publish an event to its Drop's channel. Serializes to JSON and PUBLISHes.
 * Resolves once Redis acknowledges the publish.
 */
export async function publish(
  event: PipelineEvent,
  opts: BusConnectionOptions = {},
): Promise<void> {
  const conn = getPublisher(opts.redisUrl);
  await conn.publish(channelFor(event.dropId), JSON.stringify(event));
}

/**
 * Subscribe to a Drop's event channel. Opens a DEDICATED subscriber connection,
 * SUBSCRIBEs to the channel, and invokes `onEvent` with each parsed event.
 * Resolves once the SUBSCRIBE round-trip completes (so a publish that races a
 * just-returned subscriber is reliably delivered). Returns a close function
 * that unsubscribes and quits the dedicated connection.
 */
export async function subscribe(
  dropId: string,
  onEvent: (event: PipelineEvent) => void,
  opts: BusConnectionOptions = {},
): Promise<() => Promise<void>> {
  const channel = channelFor(dropId);
  const conn = buildRedisConnection(opts.redisUrl);

  conn.on("message", (msgChannel: string, message: string) => {
    if (msgChannel !== channel) return;
    try {
      const parsed = JSON.parse(message) as PipelineEvent;
      onEvent(parsed);
    } catch (err) {
      logger.warn({ err, channel }, "event-bus: failed to parse message");
    }
  });

  await conn.subscribe(channel);

  let closed = false;
  return async () => {
    if (closed) return;
    closed = true;
    try {
      await conn.unsubscribe(channel);
    } catch {
      // Connection may already be torn down; quit() below is the hard stop.
    }
    conn.disconnect();
  };
}
