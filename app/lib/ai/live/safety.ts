// LiveSafetyAdapter — pre-pipeline safety/apparel gate (issue #15).
//
// Implements the SafetyAdapter contract from #13. The bg-removal worker calls
// this FIRST, before any BG-removal cost is incurred; on `allowed: false` the
// asset goes straight to REJECTED with no credit debit.
//
// Cost reasoning (ADR 0003 / issue: "whichever path costs the least"): we use a
// single cheap Gemini call rather than a separate moderation SKU. Gemini's
// built-in safety filter blocks genuinely unsafe content (returned as a
// blockReason), and the same lightweight call classifies apparel-vs-not so we
// reject obvious non-apparel before spending the (more expensive) matting +
// VLM stages. One provider, one limiter, no extra vendor — the lowest-cost
// path. costCents is the token-derived cost of this one classify call and
// accrues even on reject (the worker increments it).
//
// Purity: no Prisma, no BullMQ. Throws ProviderError with a numeric statusCode.
// NOTE: the bg-removal worker treats a *thrown* safety error as a PERMANENT
// failure (safety_classification_failed) — that behavior is unchanged and out
// of scope here, so we don't special-case retry.

import { GoogleGenAI, Type } from "@google/genai";

import { getGeminiLimiter, type ProviderLimiter } from "../rate-limit";
import { ProviderError } from "../errors";
import type { SafetyAdapter } from "../types";

const GEMINI_MODEL = "gemini-2.5-flash";
const GEMINI_INPUT_COST_PER_MTOK = 0.075;
const GEMINI_OUTPUT_COST_PER_MTOK = 0.3;

export const SAFETY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    isApparel: { type: Type.BOOLEAN },
    isSafe: { type: Type.BOOLEAN },
  },
  required: ["isApparel", "isSafe"],
  propertyOrdering: ["isApparel", "isSafe"],
} as const;

interface SafetyTransportResult {
  // The model's structured verdict, or `blocked: true` when Gemini's own
  // safety filter refused to answer (treated as unsafe content).
  blocked: boolean;
  json: unknown;
  usage: { inputTokens: number; outputTokens: number };
}

export interface LiveSafetyDeps {
  transport: (req: {
    imageUrl: string;
    responseSchema: unknown;
  }) => Promise<SafetyTransportResult>;
  limiter: ProviderLimiter;
  log?: (line: string) => void;
}

let injectedDeps: Partial<LiveSafetyDeps> | null = null;

export function __setLiveSafetyDeps(deps: Partial<LiveSafetyDeps>): void {
  injectedDeps = deps;
}

export function __resetLiveSafetyDeps(): void {
  injectedDeps = null;
}

function resolveDeps(): LiveSafetyDeps {
  return {
    transport: injectedDeps?.transport ?? defaultTransport,
    limiter: injectedDeps?.limiter ?? getGeminiLimiter(),
    log: injectedDeps?.log,
  };
}

function costFromUsage(usage: { inputTokens: number; outputTokens: number }): number {
  const dollars =
    (usage.inputTokens / 1_000_000) * GEMINI_INPUT_COST_PER_MTOK +
    (usage.outputTokens / 1_000_000) * GEMINI_OUTPUT_COST_PER_MTOK;
  // Round up but allow 0 for an empty-usage (e.g. a hard safety block before
  // any tokens were generated).
  return Math.ceil(dollars * 100);
}

export class LiveSafetyAdapter implements SafetyAdapter {
  async classify(imageUrl: string): Promise<{
    allowed: boolean;
    reason?: string;
    costCents: number;
  }> {
    const deps = resolveDeps();

    const result = await deps.limiter.schedule(() =>
      deps.transport({ imageUrl, responseSchema: SAFETY_RESPONSE_SCHEMA }),
    );
    const costCents = costFromUsage(result.usage);

    // Gemini's built-in filter refused → unsafe content.
    if (result.blocked) {
      return { allowed: false, reason: "unsafe_content", costCents };
    }

    const verdict = validateVerdict(result.json);
    if (!verdict.isSafe) {
      return { allowed: false, reason: "unsafe_content", costCents };
    }
    if (!verdict.isApparel) {
      return { allowed: false, reason: "not_apparel", costCents };
    }
    return { allowed: true, costCents };
  }
}

function validateVerdict(json: unknown): { isApparel: boolean; isSafe: boolean } {
  if (typeof json !== "object" || json === null) {
    throw new ProviderError("safety response is not an object", 422, "safety");
  }
  const o = json as Record<string, unknown>;
  if (typeof o.isApparel !== "boolean" || typeof o.isSafe !== "boolean") {
    throw new ProviderError("safety response missing isApparel/isSafe", 422, "safety");
  }
  return { isApparel: o.isApparel, isSafe: o.isSafe };
}

function toProviderError(err: unknown, provider: string): ProviderError {
  if (err instanceof ProviderError) return err;
  let status = 503;
  if (err && typeof err === "object") {
    const maybe = err as { status?: unknown; statusCode?: unknown };
    if (typeof maybe.status === "number") status = maybe.status;
    else if (typeof maybe.statusCode === "number") status = maybe.statusCode;
  }
  const message = err instanceof Error ? err.message : String(err);
  return new ProviderError(message, status, provider);
}

const defaultTransport: LiveSafetyDeps["transport"] = async (req) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ProviderError("GEMINI_API_KEY not set", 503, "safety");
  const ai = new GoogleGenAI({ apiKey: key });
  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: "Is the main subject of this image an apparel/clothing product? Answer isApparel and isSafe (safe-for-work, not graphic/violent).",
            },
            { fileData: { fileUri: req.imageUrl, mimeType: "image/png" } },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: req.responseSchema as object,
      },
    });

    const blockReason = response.promptFeedback?.blockReason;
    const usage = response.usageMetadata;
    const usageOut = {
      inputTokens: usage?.promptTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
    };
    if (blockReason) {
      return { blocked: true, json: null, usage: usageOut };
    }
    let json: unknown = null;
    try {
      json = JSON.parse(response.text ?? "");
    } catch {
      json = null;
    }
    return { blocked: false, json, usage: usageOut };
  } catch (err) {
    throw toProviderError(err, "safety");
  }
};
