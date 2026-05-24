// Cost-aware self-throttle for the Shopify Admin GraphQL client (issue #14,
// PRD §"Rate Limiting").
//
// Shopify's Admin API runs a leaky-bucket cost model: each call costs points
// (`actualQueryCost`), the bucket refills at `restoreRate` points/sec up to
// `maximumAvailable`. The response's `extensions.cost.throttleStatus` reports
// the live bucket. We self-throttle BEFORE a call: if firing it would drop the
// bucket below a safety floor, we wait long enough for the bucket to refill.
//
// State is keyed by shopId — each shop has an independent bucket, so one busy
// shop must never stall another. A `ShopThrottle` instance owns one shop's
// last-seen bucket; the client factory holds a per-shopId registry.

export const THROTTLE_SAFETY_MARGIN = 100;

// Typical mutation cost when we have no measured signal yet (first call, or a
// call whose cost we can't predict). Shopify mutations cluster around 10.
export const DEFAULT_ESTIMATED_COST = 10;

export interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

export type SleepFn = (ms: number) => Promise<void>;

const realSleep: SleepFn = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class ShopThrottle {
  private lastSeen: ThrottleStatus | null = null;

  constructor(
    private readonly safetyMargin: number = THROTTLE_SAFETY_MARGIN,
    private readonly sleep: SleepFn = realSleep,
  ) {}

  // Compute the wait (ms) needed before a call estimated to cost
  // `estimatedCost`, given the last-seen bucket. Pure — exposed for testing.
  computeWaitMs(estimatedCost: number): number {
    if (this.lastSeen === null) return 0;
    const { currentlyAvailable, restoreRate } = this.lastSeen;
    const needed = this.safetyMargin + estimatedCost;
    if (currentlyAvailable >= needed) return 0;
    if (restoreRate <= 0) return 0; // can't reason about refill; don't block.
    const deficit = needed - currentlyAvailable;
    return Math.ceil((deficit / restoreRate) * 1000);
  }

  // Block until the bucket can absorb a call of `estimatedCost`.
  async beforeCall(estimatedCost: number = DEFAULT_ESTIMATED_COST): Promise<void> {
    const waitMs = this.computeWaitMs(estimatedCost);
    if (waitMs > 0) {
      await this.sleep(waitMs);
      // After waiting, optimistically credit the refill so a burst of queued
      // calls doesn't each re-wait against a stale snapshot. The next real
      // response corrects this.
      if (this.lastSeen) {
        const refill = (waitMs / 1000) * this.lastSeen.restoreRate;
        this.lastSeen = {
          ...this.lastSeen,
          currentlyAvailable: Math.min(
            this.lastSeen.maximumAvailable,
            this.lastSeen.currentlyAvailable + refill,
          ),
        };
      }
    }
  }

  // Record the bucket reported by a response.
  afterCall(status: ThrottleStatus | undefined): void {
    if (status) this.lastSeen = status;
  }
}

// Per-shopId registry so independent buckets never cross-contaminate.
export class ThrottleRegistry {
  private readonly byShop = new Map<string, ShopThrottle>();

  constructor(
    private readonly safetyMargin: number = THROTTLE_SAFETY_MARGIN,
    private readonly sleep: SleepFn = realSleep,
  ) {}

  for(shopId: string): ShopThrottle {
    let t = this.byShop.get(shopId);
    if (!t) {
      t = new ShopThrottle(this.safetyMargin, this.sleep);
      this.byShop.set(shopId, t);
    }
    return t;
  }
}
