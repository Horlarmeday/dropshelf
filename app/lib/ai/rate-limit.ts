// Per-provider rate limiters (issue #15).
//
// Each live AI provider has its own published throttle. We wrap every provider
// network call in `limiter.schedule(() => providerCall())` so the worker
// process honours that throttle no matter how many BullMQ jobs run in parallel.
//
// Two layers, complementary (ADR 0008):
//   - BullMQ queue concurrency (app/lib/queues.ts) bounds how many *jobs* run
//     at once (bg-removal 10, classify 5, …).
//   - These limiters bound how fast a *provider API* is hit. A single
//     bg-removal job can fan out to fal.ai + Photoroom; ten jobs in flight
//     would otherwise hammer fal.ai past its concurrency cap. The limiter,
//     being a module-level singleton keyed by provider, holds the cap across
//     every job in the process.
//
// Limiter kinds map to each provider's limit model:
//   - rpm         → Gemini / OpenAI requests-per-minute (Bottleneck reservoir).
//   - concurrency → fal.ai / Replicate max concurrent requests.
//   - tps         → Photoroom transactions-per-second (min spacing).
//
// The limiters are injectable into the live adapters via their `__set*Deps`
// seams, so integration tests drive a fake-clock limiter instead of the
// process singletons.

import Bottleneck from "bottleneck";

export interface ProviderLimiter {
  schedule<T>(fn: () => Promise<T>): Promise<T>;
}

export type LimiterConfig =
  | { kind: "rpm"; rpm: number }
  | { kind: "concurrency"; maxConcurrent: number }
  | { kind: "tps"; tps: number };

// Build a Bottleneck configured for the given limit model. Exported so tests
// can construct isolated limiters (and so each provider singleton is built the
// same way).
export function createLimiter(config: LimiterConfig): ProviderLimiter {
  return new Bottleneck(bottleneckOptions(config));
}

function bottleneckOptions(config: LimiterConfig): Bottleneck.ConstructorOptions {
  switch (config.kind) {
    case "rpm":
      // Reservoir of `rpm` tokens, refilled to full every 60s. Calls beyond
      // the reservoir wait for the next refresh window.
      return {
        reservoir: config.rpm,
        reservoirRefreshAmount: config.rpm,
        reservoirRefreshInterval: 60_000,
      };
    case "concurrency":
      return { maxConcurrent: config.maxConcurrent };
    case "tps":
      // minTime is the minimum spacing between task *starts*: 1000ms / tps.
      return { minTime: Math.ceil(1000 / config.tps) };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Env-configured defaults. Documented in .env.example.
//   GEMINI_RPM            default 60  — Gemini 2.5 Flash paid-tier RPM headroom.
//   FALAI_MAX_CONCURRENCY default 6   — fal.ai concurrent-request budget.
//   PHOTOROOM_TPS         default 10  — Photoroom published TPS.
//   OPENAI_RPM            default 60  — GPT-4o-mini fallback RPM (engaged rarely).
// ─────────────────────────────────────────────────────────────────────────

const DEFAULTS = {
  GEMINI_RPM: 60,
  FALAI_MAX_CONCURRENCY: 6,
  PHOTOROOM_TPS: 10,
  OPENAI_RPM: 60,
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

// Module-level singletons so caps hold across every job in the worker process.
let geminiLimiter: ProviderLimiter | undefined;
let falaiLimiter: ProviderLimiter | undefined;
let photoroomLimiter: ProviderLimiter | undefined;
let openaiLimiter: ProviderLimiter | undefined;

export function getGeminiLimiter(): ProviderLimiter {
  if (!geminiLimiter) {
    geminiLimiter = createLimiter({ kind: "rpm", rpm: readPositiveInt("GEMINI_RPM") });
  }
  return geminiLimiter;
}

export function getFalaiLimiter(): ProviderLimiter {
  if (!falaiLimiter) {
    falaiLimiter = createLimiter({
      kind: "concurrency",
      maxConcurrent: readPositiveInt("FALAI_MAX_CONCURRENCY"),
    });
  }
  return falaiLimiter;
}

export function getPhotoroomLimiter(): ProviderLimiter {
  if (!photoroomLimiter) {
    photoroomLimiter = createLimiter({ kind: "tps", tps: readPositiveInt("PHOTOROOM_TPS") });
  }
  return photoroomLimiter;
}

export function getOpenaiLimiter(): ProviderLimiter {
  if (!openaiLimiter) {
    openaiLimiter = createLimiter({ kind: "rpm", rpm: readPositiveInt("OPENAI_RPM") });
  }
  return openaiLimiter;
}

// Test seam: drop the cached singletons so a test that mutates the env vars
// gets freshly-configured limiters.
export function __resetLimitersForTests(): void {
  geminiLimiter = undefined;
  falaiLimiter = undefined;
  photoroomLimiter = undefined;
  openaiLimiter = undefined;
}
