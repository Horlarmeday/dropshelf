// Integration tests for the Pipeline Progress Event Bus (issue #16).
//
// Real Redis (docker-compose.test.yml on :6380). The bus is a typed pub/sub
// keyed by dropId over Redis channels (`drop:events:<dropId>`). publish()
// serializes and PUBLISHes; subscribe() opens a dedicated subscriber
// connection, SUBSCRIBEs to the drop channel, and invokes onEvent per message.
//
// We point the bus at the test Redis (:6380) via the `redisUrl` override so we
// never touch the dev Redis (:6379). The worker's emit() delegates to publish()
// fire-and-forget; we assert it returns void synchronously and never throws.

import { afterEach, describe, expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";

import { publish, subscribe } from "../bus";
import { emit } from "../../../../worker/lib/events";
import type { PipelineEvent } from "../../../../worker/lib/events";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

// Collect the unsubscribe closures opened by each test so we always tear the
// dedicated subscriber connections down (no leaked Redis connections).
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const close = cleanups.pop();
    if (close) await close();
  }
});

/** Subscribe and wait until the SUBSCRIBE round-trip has completed. */
async function subscribeReady(
  dropId: string,
  onEvent: (e: PipelineEvent) => void,
): Promise<() => Promise<void>> {
  const unsubscribe = await subscribe(dropId, onEvent, { redisUrl: TEST_REDIS_URL });
  cleanups.push(unsubscribe);
  return unsubscribe;
}

function assetEvent(over: Partial<PipelineEvent> = {}): PipelineEvent {
  return {
    type: "asset.bg-removal.completed",
    shopId: "s1",
    dropId: "d1",
    assetId: "a1",
    attempt: 0,
    ...over,
  } as PipelineEvent;
}

describe("Pipeline Progress Event Bus (issue #16)", () => {
  it("delivers a published event to a subscriber on the matching dropId", async () => {
    const received: PipelineEvent[] = [];
    await subscribeReady("d1", (e) => received.push(e));

    await publish(assetEvent({ dropId: "d1", assetId: "a1" }), {
      redisUrl: TEST_REDIS_URL,
    });

    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 });
    expect(received[0]).toMatchObject({
      type: "asset.bg-removal.completed",
      shopId: "s1",
      dropId: "d1",
      assetId: "a1",
      attempt: 0,
    });
  });

  it("isolates channels: a d2 subscriber never receives a d1 event", async () => {
    const d1: PipelineEvent[] = [];
    const d2: PipelineEvent[] = [];
    await subscribeReady("d1", (e) => d1.push(e));
    await subscribeReady("d2", (e) => d2.push(e));

    await publish(assetEvent({ dropId: "d1", assetId: "a1" }), {
      redisUrl: TEST_REDIS_URL,
    });

    await vi.waitFor(() => expect(d1).toHaveLength(1), { timeout: 5000 });
    // Give any cross-talk a chance to land before asserting isolation.
    await delay(200);
    expect(d2).toHaveLength(0);
  });

  it("preserves order across multiple events", async () => {
    const received: PipelineEvent[] = [];
    await subscribeReady("d-order", (e) => received.push(e));

    const types: PipelineEvent["type"][] = [
      "asset.bg-removal.started",
      "asset.bg-removal.completed",
      "asset.classify.started",
      "asset.classify.completed",
    ];
    for (let i = 0; i < types.length; i++) {
      await publish(
        assetEvent({ dropId: "d-order", assetId: `a${i}`, type: types[i] }),
        { redisUrl: TEST_REDIS_URL },
      );
    }

    await vi.waitFor(() => expect(received).toHaveLength(4), { timeout: 5000 });
    expect(received.map((e) => e.type)).toEqual(types);
  });

  it("delivers a drop.state event with its payload.state", async () => {
    const received: PipelineEvent[] = [];
    await subscribeReady("d-state", (e) => received.push(e));

    await publish(
      {
        type: "drop.state",
        shopId: "s1",
        dropId: "d-state",
        assetId: "",
        attempt: 0,
        payload: { state: "COMPLETED" },
      },
      { redisUrl: TEST_REDIS_URL },
    );

    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 });
    expect(received[0].type).toBe("drop.state");
    expect(received[0].payload).toEqual({ state: "COMPLETED" });
  });

  it("unsubscribe closes the subscriber connection: no further events delivered", async () => {
    const received: PipelineEvent[] = [];
    const close = await subscribeReady("d-close", (e) => received.push(e));

    await publish(assetEvent({ dropId: "d-close", assetId: "a1" }), {
      redisUrl: TEST_REDIS_URL,
    });
    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 });

    await close();
    // pop the now-closed cleanup so afterEach doesn't double-close.
    const idx = cleanups.indexOf(close);
    if (idx >= 0) cleanups.splice(idx, 1);

    await publish(assetEvent({ dropId: "d-close", assetId: "a2" }), {
      redisUrl: TEST_REDIS_URL,
    });
    await delay(300);
    expect(received).toHaveLength(1);
  });

  it("worker emit() is fire-and-forget: returns void synchronously, publishes to the bus", async () => {
    const prevUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = TEST_REDIS_URL;
    try {
      const received: PipelineEvent[] = [];
      await subscribeReady("d-emit", (e) => received.push(e));

      const result = emit(assetEvent({ dropId: "d-emit", assetId: "a1" }));
      // emit must keep the synchronous void contract the handlers rely on.
      expect(result).toBeUndefined();

      await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 });
      expect(received[0]).toMatchObject({ dropId: "d-emit", assetId: "a1" });
    } finally {
      if (prevUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevUrl;
    }
  });

  it("emit() does not throw when Redis is unavailable (logs, never crashes the handler)", () => {
    const prevUrl = process.env.REDIS_URL;
    // Point at a dead port; the fire-and-forget publish must swallow the error.
    process.env.REDIS_URL = "redis://localhost:6399";
    try {
      expect(() => emit(assetEvent({ dropId: "d-dead", assetId: "a1" }))).not.toThrow();
    } finally {
      if (prevUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevUrl;
    }
  });
});
