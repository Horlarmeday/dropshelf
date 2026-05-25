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

// gemini-2.5-flash-lite: the cheapest multimodal model in the 2.5 family. The
// safety gate is a trivial two-boolean image classification (apparel? safe?),
// so the lite tier is ample — no need for full flash here. It runs on every
// uploaded asset before any other spend, so the lower rate matters at volume.
const GEMINI_MODEL = "gemini-2.5-flash-lite";
// gemini-2.5-flash-lite pricing (verified against ai.google.dev/gemini-api/docs/pricing):
// $0.10/1M input (text/image/video), $0.40/1M output.
const GEMINI_INPUT_COST_PER_MTOK = 0.1;
const GEMINI_OUTPUT_COST_PER_MTOK = 0.4;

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
  // Floor at 1¢ so a real call always accrues cost — the safety call sends the
  // image (prompt tokens are spent) even when Gemini's filter hard-blocks before
  // generating output. Matches the VLM adapter's `Math.max(1, …)` floor so the
  // ledger is coherent across stages.
  return Math.max(1, Math.ceil(dollars * 100));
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

// Longest-edge cap for the image handed to Gemini. Gemini tiles images at
// ~768px and a classify-grade verdict needs no more than ~1568px, so sending a
// full-resolution original (up to the 50 MB upload cap) only wastes memory,
// tokens, and egress. Downscaling here bounds the worker's transient memory to
// ~(concurrency × a few hundred KB × ~4) instead of ~(concurrency × 50 MB × 4).
// Override with VLM_MAX_IMAGE_EDGE if a golden-set regression ever needs more.
const DEFAULT_MAX_IMAGE_EDGE = 1568;

function maxImageEdge(): number {
  const raw = process.env.VLM_MAX_IMAGE_EDGE;
  if (raw === undefined || raw === "") return DEFAULT_MAX_IMAGE_EDGE;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_IMAGE_EDGE;
}

// Fetch image bytes from a (signed R2) URL, downscale to the model's effective
// resolution, and wrap them as a Gemini inlineData part. Gemini's
// fileData.fileUri can't pull an external URL, so source bytes must be sent
// inline. Downscaling happens here (not pipeline-wide) — the original raw in R2
// is untouched; bg-removal still mattes at full resolution. If the resize
// fails (corrupt/odd image), we log and fall back to the original bytes rather
// than turn a classifiable image into a permanent reject.
async function fetchInlineImagePart(
  url: string,
  log: (line: string) => void = () => {},
): Promise<{ inlineData: { data: string; mimeType: string } }> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw toProviderError(err, "safety");
  }
  if (!res.ok) {
    throw new ProviderError(`fetch ${res.status} for image`, res.status, "safety");
  }
  const original = Buffer.from(await res.arrayBuffer());
  const edge = maxImageEdge();
  try {
    const { default: sharp } = await import("sharp");
    const resized = await sharp(original)
      .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    return { inlineData: { data: resized.toString("base64"), mimeType: "image/jpeg" } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`safety: image resize failed (${message}); sending original bytes`);
    const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
    return { inlineData: { data: original.toString("base64"), mimeType } };
  }
}

const defaultTransport: LiveSafetyDeps["transport"] = async (req) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ProviderError("GEMINI_API_KEY not set", 503, "safety");
  const ai = new GoogleGenAI({ apiKey: key });
  try {
    // The Gemini Developer API does NOT fetch arbitrary HTTPS URLs via
    // fileData.fileUri (that field is for Files API / GCS URIs only — a signed
    // R2 URL returns 400 "Cannot fetch content from the provided URL", verified
    // against the live API). So we fetch the bytes from R2 ourselves and send
    // them inline as base64.
    const imagePart = await fetchInlineImagePart(req.imageUrl);
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              text: "Is the main subject of this image an apparel/clothing product? Answer isApparel and isSafe (safe-for-work, not graphic/violent).",
            },
            imagePart,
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
