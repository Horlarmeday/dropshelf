// Integration tests for the SSE progress channel (issue #16).
//
// GET /app/api/drops/:dropId/events returns a text/event-stream Response whose
// ReadableStream subscribes to the Pipeline Progress Event Bus for the Drop,
// sends an initial full-state snapshot on connect, then translates each
// internal PipelineEvent into the wire shape the browser consumes:
//   asset events → { type: 'asset_update', assetId, pipelineStatus, processedUrl? }
//   drop.state   → { type: 'drop_state', state }
//
// Real Postgres (:5433) + real Redis (:6380). The endpoint authenticates via a
// signed channel token on `?token=` (not authenticate.admin — a native
// EventSource can't carry the App Bridge header). We mint real tokens here with
// the same helper the channel-token route uses, so auth-gating and
// shop-ownership are exercised end-to-end.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import { publish } from "../../lib/events/bus";
import { signChannelToken } from "../../lib/events/channelToken";
import { makeShop, makeDrop, makeAsset } from "../../lib/test/factories";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

let prevRedisUrl: string | undefined;
let prevApiSecret: string | undefined;

beforeAll(async () => {
  await prisma.$connect();
  prevRedisUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
  prevApiSecret = process.env.SHOPIFY_API_SECRET;
  process.env.SHOPIFY_API_SECRET = "test-channel-token-secret";
});

afterAll(async () => {
  await prisma.$disconnect();
  if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = prevRedisUrl;
  if (prevApiSecret === undefined) delete process.env.SHOPIFY_API_SECRET;
  else process.env.SHOPIFY_API_SECRET = prevApiSecret;
});

interface WireEvent {
  type: string;
  [k: string]: unknown;
}

function getReq(dropId: string, token?: string): Request {
  const url = new URL(`https://example.myshopify.com/app/api/drops/${dropId}/events`);
  if (token !== undefined) url.searchParams.set("token", token);
  return new Request(url);
}

/** Call the loader with a freshly-minted, valid channel token for `shop`. */
async function callLoader(
  dropId: string,
  opts: { shop?: string; token?: string } = {},
): Promise<Response> {
  const token =
    opts.token ??
    signChannelToken({ dropId, shop: opts.shop ?? "example.myshopify.com" });
  const { loader } = await import("../app.api.drops.$dropId.events");
  return (await loader({
    request: getReq(dropId, token),
    params: { dropId },
    context: {},
  } as unknown as Parameters<typeof loader>[0])) as Response;
}

/**
 * Read SSE frames from a streamed Response until `predicate(events)` is true or
 * the timeout elapses, then cancel the stream. Returns the parsed `data:`
 * events and whether any heartbeat comment was seen.
 */
async function readFrames(
  res: Response,
  predicate: (events: WireEvent[]) => boolean,
  opts: {
    onReady?: () => Promise<void> | void;
    timeoutMs?: number;
    /** Wait until this many `data:` events have arrived before onReady fires. */
    readyAfter?: number;
  } = {},
): Promise<{ events: WireEvent[]; sawHeartbeat: boolean; cancel: () => Promise<void> }> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const events: WireEvent[] = [];
  let sawHeartbeat = false;
  let buffer = "";
  let readyFired = false;

  const cancel = async () => {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  };

  // Enforce the overall deadline by cancelling the reader from a timer — this
  // unblocks a pending reader.read() cleanly (it resolves { done: true })
  // instead of leaving a dangling/abandoned read.
  const deadline = setTimeout(() => void cancel(), timeoutMs);

  const maybeFireReady = async () => {
    if (readyFired || !opts.onReady) return;
    const threshold = opts.readyAfter ?? 1;
    if (events.length >= threshold) {
      readyFired = true;
      await opts.onReady();
    }
  };

  // If onReady doesn't depend on prior frames, fire it immediately after
  // subscribe has had a tick (the snapshot frames satisfy readyAfter anyway).
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const trimmed = frame.trim();
        if (trimmed === "") continue;
        if (trimmed.startsWith(":")) {
          sawHeartbeat = true;
          continue;
        }
        const dataLine = trimmed.split("\n").find((l) => l.startsWith("data:"));
        if (dataLine) {
          events.push(JSON.parse(dataLine.slice("data:".length).trim()) as WireEvent);
        }
      }
      await maybeFireReady();
      if (predicate(events)) break;
    }
  } finally {
    clearTimeout(deadline);
  }

  return { events, sawHeartbeat, cancel };
}

describe("GET /app/api/drops/:dropId/events (issue #16)", () => {
  it("rejects a request with no token (401)", async () => {
    const res = await callLoader("nonexistent", { token: "" });
    expect(res.status).toBe(401);
  });

  it("rejects a request whose token was minted for a different Drop (401)", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    // Token's dropId points elsewhere → fails the token.dropId === params check.
    const token = signChannelToken({ dropId: "some-other-drop", shop: shop.shopifyDomain });
    const res = await callLoader(drop.id, { token });
    expect(res.status).toBe(401);
  });

  it("returns 404 when the token's shop does not own the Drop", async () => {
    const owner = await makeShop(prisma);
    const drop = await makeDrop(prisma, owner.id, { state: "PROCESSING" });
    const other = await makeShop(prisma);

    // Valid token for THIS drop, but minted for a shop that doesn't own it.
    const res = await callLoader(drop.id, { shop: other.shopifyDomain });
    expect(res.status).toBe(404);
  });

  it("sends an initial full-state snapshot on connect", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const a1 = await makeAsset(prisma, drop.id, { pipelineStatus: "BG_REMOVED" });
    const a2 = await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFYING" });

    const res = await callLoader(drop.id, { shop: shop.shopifyDomain });
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");
    expect(res.headers.get("Cache-Control")).toContain("no-store");

    const { events, cancel } = await readFrames(
      res,
      (evs) =>
        evs.some((e) => e.type === "drop_state") &&
        evs.filter((e) => e.type === "asset_update").length >= 2,
    );
    await cancel();

    const updates = events.filter((e) => e.type === "asset_update");
    const byId = new Map(updates.map((u) => [u.assetId as string, u.pipelineStatus]));
    expect(byId.get(a1.id)).toBe("BG_REMOVED");
    expect(byId.get(a2.id)).toBe("CLASSIFYING");
    const dropState = events.find((e) => e.type === "drop_state");
    expect(dropState?.state).toBe("PROCESSING");
  });

  it("streams published asset events in order, translated to the wire shape", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const asset = await makeAsset(prisma, drop.id, { pipelineStatus: "UPLOADED" });

    const res = await callLoader(drop.id, { shop: shop.shopifyDomain });

    const { events, cancel } = await readFrames(
      res,
      // snapshot is 1 asset_update + 1 drop_state, then 3 live updates.
      (evs) => evs.filter((e) => e.type === "asset_update").length >= 4,
      {
        readyAfter: 2,
        onReady: async () => {
          for (const type of [
            "asset.bg-removal.started",
            "asset.bg-removal.completed",
            "asset.classify.completed",
          ] as const) {
            await publish(
              { type, shopId: shop.id, dropId: drop.id, assetId: asset.id, attempt: 0 },
              { redisUrl: TEST_REDIS_URL },
            );
          }
        },
      },
    );
    await cancel();

    // First asset_update is the snapshot (UPLOADED); the rest are the streamed
    // updates in arrival order.
    const streamed = events
      .filter((e) => e.type === "asset_update" && e.assetId === asset.id)
      .map((e) => e.pipelineStatus);
    expect(streamed).toEqual(["UPLOADED", "BG_REMOVING", "BG_REMOVED", "CLASSIFIED"]);
  });

  it("includes a signed processedUrl on the BG_REMOVED event", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const asset = await makeAsset(prisma, drop.id, {
      pipelineStatus: "BG_REMOVING",
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/p.png`,
    });

    const res = await callLoader(drop.id, { shop: shop.shopifyDomain });

    const { events, cancel } = await readFrames(
      res,
      (evs) => evs.some((e) => e.pipelineStatus === "BG_REMOVED"),
      {
        readyAfter: 2,
        onReady: async () => {
          await publish(
            {
              type: "asset.bg-removal.completed",
              shopId: shop.id,
              dropId: drop.id,
              assetId: asset.id,
              attempt: 0,
            },
            { redisUrl: TEST_REDIS_URL },
          );
        },
      },
    );
    await cancel();

    const bgDone = events.find(
      (e) => e.pipelineStatus === "BG_REMOVED" && e.assetId === asset.id,
    );
    expect(bgDone).toBeDefined();
    expect(typeof bgDone?.processedUrl).toBe("string");
    expect(String(bgDone?.processedUrl)).toContain("/processed/");
  });

  it("translates a drop.state event into a drop_state wire frame", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });

    const res = await callLoader(drop.id, { shop: shop.shopifyDomain });

    const { events, cancel } = await readFrames(
      res,
      (evs) => evs.filter((e) => e.type === "drop_state").length >= 2,
      {
        readyAfter: 1,
        onReady: async () => {
          await publish(
            {
              type: "drop.state",
              shopId: shop.id,
              dropId: drop.id,
              assetId: "",
              attempt: 0,
              payload: { state: "COMPLETED" },
            },
            { redisUrl: TEST_REDIS_URL },
          );
        },
      },
    );
    await cancel();

    const states = events.filter((e) => e.type === "drop_state").map((e) => e.state);
    expect(states).toContain("COMPLETED");
  });

  it("emits periodic heartbeat comments to keep the stream open", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });

    const prevHeartbeat = process.env.SSE_HEARTBEAT_MS;
    process.env.SSE_HEARTBEAT_MS = "500";
    const res = await callLoader(drop.id, { shop: shop.shopifyDomain });

    // Heartbeat cadence is short in tests via env; wait long enough to see one.
    const { sawHeartbeat, cancel } = await readFrames(res, () => false, {
      timeoutMs: 2500,
    });
    await cancel();
    expect(sawHeartbeat).toBe(true);
    if (prevHeartbeat === undefined) delete process.env.SSE_HEARTBEAT_MS;
    else process.env.SSE_HEARTBEAT_MS = prevHeartbeat;
  });
});
