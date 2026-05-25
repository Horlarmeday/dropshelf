// Integration test for the drop.state emit added to maybeCompleteDrop (#16).
//
// The Drop-completion path is the one worker-side logic addition this issue
// makes: when the pipeline drains and the Drop transitions PROCESSING →
// COMPLETED, maybeCompleteDrop publishes a drop.state event so a watching
// processing screen can auto-redirect. We subscribe to the real bus and drive
// a real completion through Postgres to assert the event fires — and that it
// does NOT fire while the Drop is still in-flight.
//
// Real Postgres (:5433) + real Redis (:6380), per tdd:integration-first.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { subscribe } from "../../../app/lib/events/bus";
import type { PipelineEvent } from "../events";
import { maybeCompleteDrop } from "../maybeCompleteDrop";
import { makeShop, makeDrop, makeAsset, makeBinding } from "../../../app/lib/test/factories";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

// maybeCompleteDrop's emit() reads REDIS_URL via the bus publisher; point it at
// the test Redis so the publish lands on the same instance our subscriber uses.
let prevRedisUrl: string | undefined;

const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  await prisma.$connect();
  prevRedisUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
});

afterAll(async () => {
  await prisma.$disconnect();
  if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = prevRedisUrl;
});

afterEach(async () => {
  while (cleanups.length > 0) {
    const close = cleanups.pop();
    if (close) await close();
  }
});

describe("maybeCompleteDrop drop.state emit (#16)", () => {
  it("emits drop.state COMPLETED when the pipeline drains", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    const asset = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    await makeBinding(prisma, asset.id, { reviewState: "AUTO_BOUND" });

    const received: PipelineEvent[] = [];
    cleanups.push(
      await subscribe(drop.id, (e) => received.push(e), { redisUrl: TEST_REDIS_URL }),
    );

    await prisma.$transaction(async (tx) => {
      await maybeCompleteDrop(tx, drop.id);
    });

    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 });
    expect(received[0]).toMatchObject({
      type: "drop.state",
      dropId: drop.id,
      shopId: shop.id,
      payload: { state: "COMPLETED" },
    });

    const persisted = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(persisted.state).toBe("COMPLETED");
  });

  it("does not emit while the Drop is still in-flight (a pending review remains)", async () => {
    const shop = await makeShop(prisma);
    const drop = await makeDrop(prisma, shop.id, { state: "PROCESSING" });
    // One asset terminal, one binding still PENDING_REVIEW → completion guard
    // fails, so no transition and no event.
    const a1 = await makeAsset(prisma, drop.id, { pipelineStatus: "BOUND" });
    await makeBinding(prisma, a1.id, { reviewState: "AUTO_BOUND" });
    const a2 = await makeAsset(prisma, drop.id, { pipelineStatus: "CLASSIFIED" });
    await makeBinding(prisma, a2.id, { reviewState: "PENDING_REVIEW" });

    const received: PipelineEvent[] = [];
    cleanups.push(
      await subscribe(drop.id, (e) => received.push(e), { redisUrl: TEST_REDIS_URL }),
    );

    await prisma.$transaction(async (tx) => {
      await maybeCompleteDrop(tx, drop.id);
    });

    // Give any stray publish time to arrive before asserting silence.
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toHaveLength(0);

    const persisted = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(persisted.state).toBe("PROCESSING");
  });
});
