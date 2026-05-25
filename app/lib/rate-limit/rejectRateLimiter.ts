// Per-shop safety-reject rate limiter (issue #54).
//
// #15's policy: a safety-rejected upload produces no store-ready image, so it
// is NOT charged a credit. That's correct — but "free" must not mean "free and
// infinite." A scripted flood of junk uploads would run up our Gemini/fal.ai
// bill with zero revenue. This module is the abuse guard: a per-shop,
// rolling-window count of safety rejects, plus a gate the upload-complete route
// reads to block a shop that has exceeded the limit until the window rolls.
//
// Why a THIRD rate-limit module (not app/lib/ai/rate-limit.ts or
// app/lib/shopify/throttle.ts)? Both of those are in-process (Bottleneck /
// leaky-bucket) and keyed by *provider* or smoothing a *request rate*. This
// concern is different on every axis: keyed per *shop* (the billing-abuse
// unit), it must be *persistent + cross-process* — the worker increments it and
// the web `complete` route reads it — so it MUST live in Redis, not in worker
// memory. It is a rolling-window *count with a gate*, not a rate smoother. We
// mirror those modules' conventions (env-with-documented-default reader, a
// `__resetForTests` seam, a lazy module-level client, no console.log) but the
// mechanism is plain Redis INCR/EXPIRE.
//
// Storage:
//   - Rolling window:  reject:window:<shopId>            TTL = REJECT_RATE_WINDOW_SECONDS
//   - Daily total:     reject:daily:<shopId>:<YYYY-MM-DD> TTL = ~26h (#27 signal)
//
// The reject counter is the only writer of these keys; #15's safety-reject
// branch calls recordReject(), the route reads isBlocked(), and #27 will read
// getRejectSignal(). No schema change — Redis-only, self-expiring.

import type IORedis from "ioredis";

import { buildRedisConnection } from "../queues";

// ─────────────────────────────────────────────────────────────────────────
// Env-configured defaults. Documented in .env.example.
//   REJECT_RATE_LIMIT          default 20   — max safety-rejects per shop per
//                                             window before uploads are blocked.
//   REJECT_RATE_WINDOW_SECONDS default 3600 — rolling-window length (= rolling
//                                             key TTL); 1 hour.
// The default 20/hour clears normal mistake-correction behavior — a real
// merchant correcting a few bad files never approaches 20 rejects/hour — while
// throttling a sustained flood. A future per-shop override arrives via the #30
// feature-flag module; this module reads only env + the global default, and is
// structured so that override is a clean drop-in (route the limit through a
// resolver, not a hardcoded constant).
// ─────────────────────────────────────────────────────────────────────────

const DEFAULTS = {
  REJECT_RATE_LIMIT: 20,
  REJECT_RATE_WINDOW_SECONDS: 3600,
} as const;

function readPositiveInt(name: keyof typeof DEFAULTS): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return DEFAULTS[name];
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}=${raw}; expected a positive number`);
  }
  return Math.floor(parsed);
}

export const REJECT_RATE_LIMIT = readPositiveInt("REJECT_RATE_LIMIT");
export const REJECT_RATE_WINDOW_SECONDS = readPositiveInt(
  "REJECT_RATE_WINDOW_SECONDS",
);

// The daily key outlives the rolling window so #27's once-a-day reconciliation
// always finds today's (and a little of yesterday's) total regardless of when
// it runs. 26h gives the cron comfortable slack past midnight.
const DAILY_TTL_SECONDS = 26 * 3600;

// ─────────────────────────────────────────────────────────────────────────
// Key builders (exported so tests can assert TTLs without re-deriving the
// scheme, and so #27 could read the same keys if it ever wanted raw access).
// ─────────────────────────────────────────────────────────────────────────

export function rollingKey(shopId: string): string {
  return `reject:window:${shopId}`;
}

function dayStamp(now: Date): string {
  // UTC calendar day. A shop's "daily" total is a coarse abuse signal, not a
  // billing boundary, so UTC (not shop-local) is fine and keeps the key stable.
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

export function dailyKey(shopId: string, now: Date): string {
  return `reject:daily:${shopId}:${dayStamp(now)}`;
}

// ─────────────────────────────────────────────────────────────────────────
// Lazy Redis singleton. Built on first use (NOT at import) so integration
// tests that mutate REDIS_URL in beforeEach — or inject a test client via
// __setRedisForTests — get the right connection. This is a plain Redis client
// (INCR/EXPIRE), never a BullMQ Worker/QueueEvents blocking connection.
// ─────────────────────────────────────────────────────────────────────────

let client: IORedis | undefined;

function getRedis(): IORedis {
  if (!client) {
    client = buildRedisConnection();
  }
  return client;
}

// Test seam: inject a Redis client (e.g. one pointed at the :6380 test Redis)
// and drop it afterwards. Mirrors __resetLimitersForTests in ai/rate-limit.ts.
export function __setRedisForTests(redis: IORedis): void {
  client = redis;
}

export function __resetForTests(): void {
  client = undefined;
}

// Atomic "increment and set TTL only when the key is first created." A plain
// INCR-then-EXPIRE has a window where a crash between the two leaves an
// immortal key; doing it in one Lua script closes that. Returns the new count.
const INCR_WITH_TTL_ON_FIRST = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return n
`;

async function incrWithTtlOnFirst(
  redis: IORedis,
  key: string,
  ttlSeconds: number,
): Promise<number> {
  const n = await redis.eval(INCR_WITH_TTL_ON_FIRST, 1, key, String(ttlSeconds));
  return Number(n);
}

/**
 * Record one safety reject for a shop. Increments the rolling-window counter
 * (setting the window TTL on the first reject) and the daily total. Returns the
 * new rolling count. Called by the bg-removal worker's safety-reject branch
 * (#15) — the ONLY writer.
 */
export async function recordReject(shopId: string): Promise<number> {
  const redis = getRedis();
  const now = new Date();
  const [rollingCount] = await Promise.all([
    incrWithTtlOnFirst(redis, rollingKey(shopId), REJECT_RATE_WINDOW_SECONDS),
    incrWithTtlOnFirst(redis, dailyKey(shopId, now), DAILY_TTL_SECONDS),
  ]);
  return rollingCount;
}

/**
 * True once a shop has *exceeded* REJECT_RATE_LIMIT rejects in the current
 * window. The Nth reject (== limit) is still allowed through; the gate blocks
 * the next attempt. The upload-complete route reads this before enqueuing
 * bg-removal.
 */
export async function isBlocked(shopId: string): Promise<boolean> {
  const redis = getRedis();
  const raw = await redis.get(rollingKey(shopId));
  const count = raw === null ? 0 : Number(raw);
  return count > REJECT_RATE_LIMIT;
}

export interface RejectSignal {
  /** Rejects in the current rolling window (resets when the window rolls). */
  rollingCount: number;
  /** Rejects today (UTC calendar day); outlives the rolling window. */
  dailyTotal: number;
}

/**
 * Per-shop reject signal for #27's cost-reconciliation alert: the live rolling
 * count and today's total. #27 owns the alert; this only exposes the numbers.
 */
export async function getRejectSignal(shopId: string): Promise<RejectSignal> {
  const redis = getRedis();
  const now = new Date();
  const [rollingRaw, dailyRaw] = await Promise.all([
    redis.get(rollingKey(shopId)),
    redis.get(dailyKey(shopId, now)),
  ]);
  return {
    rollingCount: rollingRaw === null ? 0 : Number(rollingRaw),
    dailyTotal: dailyRaw === null ? 0 : Number(dailyRaw),
  };
}
