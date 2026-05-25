// Rolling-window reject limiter (issue #54) — integration test against real
// Redis.
//
// The limiter is thin Redis glue (INCR + EXPIRE-on-first, a second daily-total
// key, a count read, a `count > limit` gate). Testing it against a *fake* Redis
// would only assert the mock — the behavior that matters (TTL expiry → window
// roll, atomic incr-and-set-TTL) is Redis's, so we exercise it against the real
// docker-compose.test.yml Redis on :6380. The window-roll case uses `pexpire`
// to fast-forward the key rather than sleeping for an hour.
//
// `buildRedisConnection()` reads REDIS_URL; the integration config loads .env
// (REDIS_URL=:6379). We point the limiter explicitly at TEST_REDIS_URL (:6380)
// via the injectable client seam so this spec never touches the dev Redis.

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  recordReject,
  isBlocked,
  getRejectSignal,
  REJECT_RATE_LIMIT,
  REJECT_RATE_WINDOW_SECONDS,
  rollingKey,
  dailyKey,
  __setRedisForTests,
  __resetForTests,
} from "../rejectRateLimiter";
import { buildRedisConnection } from "../../queues";

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";
const redis = buildRedisConnection(TEST_REDIS_URL);

let shopCounter = 0;
function freshShopId(): string {
  shopCounter += 1;
  return `shop-rl-${Date.now().toString(36)}-${shopCounter}`;
}

beforeEach(() => {
  __setRedisForTests(redis);
});

afterEach(async () => {
  // Clear any keys this limiter touched. We use unique shop ids per test, so a
  // pattern delete keyed on the prefix is safe and cheap.
  __resetForTests();
});

afterAll(async () => {
  await redis.quit();
});

describe("rejectRateLimiter — defaults", () => {
  it("documents the issue's defaults: 20 rejects / 3600s window", () => {
    expect(REJECT_RATE_LIMIT).toBe(20);
    expect(REJECT_RATE_WINDOW_SECONDS).toBe(3600);
  });
});

describe("rejectRateLimiter — rolling window counter", () => {
  it("first reject sets the rolling key with TTL = window", async () => {
    const shopId = freshShopId();

    const count = await recordReject(shopId);
    expect(count).toBe(1);

    const ttl = await redis.ttl(rollingKey(shopId));
    // TTL is the full window, give or take a second of clock slop.
    expect(ttl).toBeGreaterThan(REJECT_RATE_WINDOW_SECONDS - 5);
    expect(ttl).toBeLessThanOrEqual(REJECT_RATE_WINDOW_SECONDS);
  });

  it("N increments within the window report count N", async () => {
    const shopId = freshShopId();
    for (let i = 1; i <= 5; i += 1) {
      const count = await recordReject(shopId);
      expect(count).toBe(i);
    }
    const signal = await getRejectSignal(shopId);
    expect(signal.rollingCount).toBe(5);
  });

  it("a second incr does not extend the TTL set on the first", async () => {
    const shopId = freshShopId();
    await recordReject(shopId);
    // Shrink the key's TTL to simulate time having passed.
    await redis.pexpire(rollingKey(shopId), 2000);
    await recordReject(shopId);
    const ttl = await redis.pttl(rollingKey(shopId));
    // If the limiter reset TTL on every incr, this would jump back to ~3600s.
    expect(ttl).toBeLessThanOrEqual(2000);
  });
});

describe("rejectRateLimiter — isBlocked gate", () => {
  it("is not blocked below or at the limit; flips true once count exceeds the limit", async () => {
    const shopId = freshShopId();

    // Drive the counter up to exactly the limit. At == limit, NOT blocked yet:
    // the policy blocks once a shop *exceeds* the limit (the Nth reject is the
    // last allowed; the next attempt is blocked).
    for (let i = 0; i < REJECT_RATE_LIMIT; i += 1) {
      await recordReject(shopId);
    }
    expect(await isBlocked(shopId)).toBe(false);

    // One more reject pushes count to limit+1 → blocked.
    await recordReject(shopId);
    expect(await isBlocked(shopId)).toBe(true);
  });

  it("a shop with no rejects is never blocked", async () => {
    const shopId = freshShopId();
    expect(await isBlocked(shopId)).toBe(false);
    const signal = await getRejectSignal(shopId);
    expect(signal.rollingCount).toBe(0);
  });
});

describe("rejectRateLimiter — window roll", () => {
  it("after the window key expires, the count resets and isBlocked is false again", async () => {
    const shopId = freshShopId();
    for (let i = 0; i <= REJECT_RATE_LIMIT; i += 1) {
      await recordReject(shopId);
    }
    expect(await isBlocked(shopId)).toBe(true);

    // Fast-forward: expire the rolling key (the window has rolled).
    await redis.del(rollingKey(shopId));

    expect(await isBlocked(shopId)).toBe(false);
    expect((await getRejectSignal(shopId)).rollingCount).toBe(0);
  });
});

describe("rejectRateLimiter — per-shop isolation", () => {
  it("one shop crossing the limit does not block another shop", async () => {
    const shopA = freshShopId();
    const shopB = freshShopId();

    for (let i = 0; i <= REJECT_RATE_LIMIT; i += 1) {
      await recordReject(shopA);
    }
    expect(await isBlocked(shopA)).toBe(true);

    await recordReject(shopB);
    expect(await isBlocked(shopB)).toBe(false);
    expect((await getRejectSignal(shopB)).rollingCount).toBe(1);
  });
});

describe("rejectRateLimiter — daily total signal (#27)", () => {
  it("recordReject increments a daily total exposed via getRejectSignal", async () => {
    const shopId = freshShopId();
    await recordReject(shopId);
    await recordReject(shopId);
    await recordReject(shopId);

    const signal = await getRejectSignal(shopId);
    expect(signal.dailyTotal).toBe(3);
    // The daily key carries a calendar-day suffix and its own TTL > the window.
    const ttl = await redis.ttl(dailyKey(shopId, new Date()));
    expect(ttl).toBeGreaterThan(REJECT_RATE_WINDOW_SECONDS);
  });

  it("the rolling window can roll while the daily total persists", async () => {
    const shopId = freshShopId();
    await recordReject(shopId);
    await recordReject(shopId);

    // Roll the rolling window only.
    await redis.del(rollingKey(shopId));

    const signal = await getRejectSignal(shopId);
    expect(signal.rollingCount).toBe(0);
    expect(signal.dailyTotal).toBe(2);
  });
});
