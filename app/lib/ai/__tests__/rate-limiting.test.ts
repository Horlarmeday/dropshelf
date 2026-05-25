// Per-provider rate-limiter tests (issue #15) — fake clock.
//
// The limiters wrap each provider's network calls so the adapter respects the
// provider's published limits regardless of how many BullMQ jobs run in
// parallel (the queue concurrency cap and the limiter are complementary layers
// — see ADR 0008). We assert observable behaviour under burst load with
// Vitest fake timers rather than wall-clock sleeps:
//   - Gemini / OpenAI: requests-per-minute reservoir.
//   - fal.ai / Replicate: max-concurrent cap.
//   - Photoroom: min-spacing (TPS) between starts.
//   - independence: saturating one limiter never delays another.
//
// Note on advancing the fake clock: Bottleneck dispatches its first job and
// each subsequent one through dynamically-scheduled timers. A single
// `advanceTimersByTimeAsync(window)` large enough to cover the whole burst
// drains those recursively-added timers; stepping the clock in small chunks
// can land between Bottleneck's internal re-schedules, so we advance once.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLimiter } from "../rate-limit";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// Resolve after a fixed (fake-clock) duration so we can observe in-flight
// overlap; `onStart` records the moment the task body begins.
function makeTask(durationMs: number, onStart: () => void): () => Promise<void> {
  return () =>
    new Promise<void>((resolve) => {
      onStart();
      setTimeout(resolve, durationMs);
    });
}

describe("rate-limit — concurrency cap (fal.ai/Replicate)", () => {
  it("never runs more than `maxConcurrent` tasks at once under burst", async () => {
    const limiter = createLimiter({ kind: "concurrency", maxConcurrent: 2 });

    let inFlight = 0;
    let peak = 0;
    const task = makeTask(100, () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
    });
    const wrapped = () =>
      limiter.schedule(task).then(() => {
        inFlight -= 1;
      });

    // Burst of 6 against a cap of 2 → 3 sequential waves of 100ms.
    const all = Promise.all(Array.from({ length: 6 }, () => wrapped()));
    await vi.advanceTimersByTimeAsync(1000);
    await all;

    expect(peak).toBe(2);
  });
});

describe("rate-limit — RPM reservoir (Gemini/OpenAI)", () => {
  it("admits rpm calls in the first window and defers the rest to the next", async () => {
    // 3 requests/minute. The 4th waits for the reservoir to refresh at +60s.
    const limiter = createLimiter({ kind: "rpm", rpm: 3 });

    const starts: number[] = [];
    const fire = () =>
      limiter.schedule(async () => {
        starts.push(Date.now());
      });

    const all = Promise.all(Array.from({ length: 4 }, () => fire()));

    // Drain everything the first reservoir allows (well under a minute).
    await vi.advanceTimersByTimeAsync(1000);
    expect(starts.length).toBe(3);

    // Cross the reservoir-refresh boundary → the 4th runs.
    await vi.advanceTimersByTimeAsync(60_000);
    await all;
    expect(starts.length).toBe(4);

    // The 4th started at least a refresh interval after the first three.
    expect(starts[3] - starts[2]).toBeGreaterThanOrEqual(60_000 - 1000);
  });
});

describe("rate-limit — TPS spacing (Photoroom)", () => {
  it("spaces task starts by at least 1/TPS", async () => {
    // 5 TPS → 200ms minimum spacing between starts.
    const limiter = createLimiter({ kind: "tps", tps: 5 });

    const starts: number[] = [];
    const fire = () =>
      limiter.schedule(async () => {
        starts.push(Date.now());
      });

    const all = Promise.all(Array.from({ length: 3 }, () => fire()));
    await vi.advanceTimersByTimeAsync(1000);
    await all;

    // Bottleneck targets `minTime` (200ms) spacing; its dispatcher baseline is
    // set sub-tick at construction, so observed gaps land at ~199ms. Allow a
    // 1-tick tolerance — the point is the cap is enforced (not 0ms back-to-back)
    // and tracks 1/TPS, not that it's exact to the millisecond.
    const minSpacing = 199;
    expect(starts.length).toBe(3);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(minSpacing);
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(minSpacing);
  });
});

describe("rate-limit — independence", () => {
  it("saturating one limiter does not delay another", async () => {
    const slow = createLimiter({ kind: "concurrency", maxConcurrent: 1 });
    const fast = createLimiter({ kind: "concurrency", maxConcurrent: 10 });

    // Saturate `slow` with a long task that holds its single slot.
    let slowReleased = false;
    const slowJob = slow.schedule(makeTask(10_000, () => {})).then(() => {
      slowReleased = true;
    });

    // `fast` runs immediately despite `slow` being blocked.
    let fastRan = false;
    const fastJob = fast.schedule(async () => {
      fastRan = true;
    });

    await vi.advanceTimersByTimeAsync(100);
    await fastJob;
    expect(fastRan).toBe(true);
    expect(slowReleased).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    await slowJob;
    expect(slowReleased).toBe(true);
  });
});
