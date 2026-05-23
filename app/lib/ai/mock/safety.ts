import type { SafetyAdapter } from "../types.js";

interface SafetyVerdict {
  allowed: boolean;
  reason?: string;
  costCents: number;
}

const overrides = new Map<string, SafetyVerdict>();

export function __setSafetyVerdictFor(
  assetId: string,
  verdict: SafetyVerdict,
): void {
  overrides.set(assetId, verdict);
}

export function __resetSafetyOverrides(): void {
  overrides.clear();
}

export class MockSafetyAdapter implements SafetyAdapter {
  async classify(imageUrl: string): Promise<SafetyVerdict> {
    if (!imageUrl || typeof imageUrl !== "string") {
      throw new Error("MockSafetyAdapter: imageUrl must be a non-empty string");
    }

    // Extract asset ID from URL path (strip query params for signed URLs).
    const pathOnly = imageUrl.split("?")[0];
    for (const [assetId, verdict] of overrides) {
      if (pathOnly.includes(assetId)) {
        return { ...verdict };
      }
    }

    return { allowed: true, costCents: 0 };
  }
}
