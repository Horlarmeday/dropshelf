// LiveVlmAdapter — real variant classification via Gemini 2.5 Flash (issue
// #15). Implements the VlmAdapter contract from #13.
//
// Per ADR 0003: Gemini 2.5 Flash is the PRIMARY VLM with structured output
// (responseSchema). OpenAI (GPT-4o-mini) is a circuit-breaker FALLBACK only —
// invoked when the Gemini call throws (outage / sustained error), never as a
// default or a route-by-complexity. The fallback prompt + schema are kept in
// sync but emergency-only. (Sustained-error-rate tripping is deferred at MVP;
// the breaker here is "Gemini threw → try OpenAI once", which satisfies the ADR
// — documented in the PR.)
//
// The model picks the best-matching variant from variantTargets, assigns a
// HERO/GALLERY role with a confidence in [0,1], and writes the alt-text in the
// same call (Alt-text Template: `[Color] [Product title] — [Role]` + a visual-
// attribute phrase). colorReferences (ADR 0002 ground-truth swatches) are
// resolved to signed URLs and passed as additional grounding images.
//
// Purity: no Prisma, no BullMQ. Receives VlmInput, returns the classification +
// token-derived cost. Throws ProviderError with a numeric statusCode so the
// classify worker's retryable(>=500) / permanent(<500) branch works: a
// structured-output parse failure is permanent (422) — a re-call returns the
// same garbage.

import { GoogleGenAI, Type } from "@google/genai";
import OpenAI from "openai";

import { signGet as realSignGet } from "../../r2/storage";
import { getGeminiLimiter, getOpenaiLimiter, type ProviderLimiter } from "../rate-limit";
import { ProviderError } from "../errors";
import type { VlmAdapter, VlmInput } from "../types";

const GEMINI_MODEL = "gemini-2.5-flash";
const OPENAI_MODEL = "gpt-4o-mini";

// Token-derived cost (integer cents, rounded up so we never under-bill).
// gemini-2.5-flash pricing (verified against ai.google.dev/gemini-api/docs/pricing):
// $0.30/1M input (text/image/video), $2.50/1M output. (The earlier $0.075/$0.30
// figures were the legacy gemini-1.5-flash rates.) A typical 1024² classify call
// is well under 1¢; we round up to 1¢ minimum so a real call always accrues cost.
const GEMINI_INPUT_COST_PER_MTOK = 0.3;
const GEMINI_OUTPUT_COST_PER_MTOK = 2.5;
const OPENAI_INPUT_COST_PER_MTOK = 0.15;
const OPENAI_OUTPUT_COST_PER_MTOK = 0.6;

// ─────────────────────────────────────────────────────────────────────────
// Structured-output schema. Gemini's responseSchema covers
// {productId, color, role, confidence, altText}; the adapter maps productId →
// the matched target's product/variant shopify ids. We ask the model to return
// the variantShopifyId it picked so the mapping is unambiguous.
// ─────────────────────────────────────────────────────────────────────────

export const GEMINI_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    variantShopifyId: { type: Type.STRING },
    color: { type: Type.STRING },
    role: { type: Type.STRING, enum: ["HERO", "GALLERY"] },
    confidence: { type: Type.NUMBER },
    altText: { type: Type.STRING },
  },
  required: ["variantShopifyId", "color", "role", "confidence", "altText"],
  propertyOrdering: ["variantShopifyId", "color", "role", "confidence", "altText"],
} as const;

interface VlmStructuredResponse {
  variantShopifyId: string;
  color: string;
  role: "HERO" | "GALLERY";
  confidence: number;
  altText: string;
}

interface TransportResult {
  json: unknown;
  usage: { inputTokens: number; outputTokens: number };
}

export interface LiveVlmDeps {
  geminiTransport: (req: {
    prompt: string;
    imageUrl: string;
    colorRefUrls: string[];
    responseSchema: unknown;
  }) => Promise<TransportResult>;
  openaiTransport: (req: {
    prompt: string;
    imageUrl: string;
    colorRefUrls: string[];
  }) => Promise<TransportResult>;
  signGet: (key: string, opts?: { ttlSeconds?: number }) => Promise<string>;
  limiters: { gemini: ProviderLimiter; openai: ProviderLimiter };
  log?: (line: string) => void;
}

let injectedDeps: Partial<LiveVlmDeps> | null = null;

export function __setLiveVlmDeps(deps: Partial<LiveVlmDeps>): void {
  injectedDeps = deps;
}

export function __resetLiveVlmDeps(): void {
  injectedDeps = null;
}

function resolveDeps(): LiveVlmDeps {
  return {
    geminiTransport: injectedDeps?.geminiTransport ?? defaultGeminiTransport,
    openaiTransport: injectedDeps?.openaiTransport ?? defaultOpenaiTransport,
    signGet: injectedDeps?.signGet ?? ((key, opts) => realSignGet(key, opts)),
    limiters: injectedDeps?.limiters ?? {
      gemini: getGeminiLimiter(),
      openai: getOpenaiLimiter(),
    },
    log: injectedDeps?.log,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Prompt assembly (pure).
// ─────────────────────────────────────────────────────────────────────────

export function buildPrompt(input: VlmInput): string {
  const candidates = input.variantTargets
    .map(
      (v, i) =>
        `${i + 1}. variantShopifyId=${v.variantShopifyId} | product="${v.productTitle}" | color="${v.color}"${
          v.size ? ` | size="${v.size}"` : ""
        }`,
    )
    .join("\n");

  // Ground-truth references reach the prompt two ways (ADR 0002, issue #19):
  //   - imageR2Key refs are attached as additional grounding images (named so
  //     the model can line each swatch up with its color label);
  //   - hex-only refs (the common JIT-capture path) have no image, so we pass
  //     the hex as a textual ground-truth hint instead of dropping it.
  const allRefs = input.colorReferences ?? [];
  const imageRefs = allRefs.filter((c) => c.imageR2Key);
  const hexRefs = allRefs.filter((c) => !c.imageR2Key && c.hex);

  const imageRefLine =
    imageRefs.length > 0
      ? `\nGround-truth color swatches are attached as additional images, labelled: ${imageRefs
          .map((c) => `"${c.colorLabel}"`)
          .join(", ")}. Use them to disambiguate close colors.`
      : "";

  const hexRefLine =
    hexRefs.length > 0
      ? `\nGround-truth hex values for these colors: ${hexRefs
          .map((c) => `"${c.colorLabel}" ≈ ${c.hex}`)
          .join(", ")}. Treat them as the authoritative color for that label.`
      : "";

  const refs = `${imageRefLine}${hexRefLine}`;

  return [
    "You are matching a product photo to one of a fixed list of catalog variants.",
    "Pick the single best-matching variant for the garment in the FIRST image.",
    "Assign role HERO if it is a clean front-facing primary shot, otherwise GALLERY.",
    "Return confidence in [0,1] reflecting how sure you are of the variant match.",
    "Write alt-text as: [Color] [Product title] — [Role], followed by a short visual-attribute phrase.",
    "",
    "Candidate variants:",
    candidates,
    refs,
  ].join("\n");
}

// ─────────────────────────────────────────────────────────────────────────
// Response validation (hand-rolled — zod is not a project dependency). A
// malformed response that doesn't match the schema is a permanent failure.
// ─────────────────────────────────────────────────────────────────────────

function validateResponse(json: unknown): VlmStructuredResponse {
  if (typeof json !== "object" || json === null) {
    throw new ProviderError("VLM response is not an object", 422, "vlm");
  }
  const o = json as Record<string, unknown>;
  const variantShopifyId = o.variantShopifyId;
  const color = o.color;
  const role = o.role;
  const confidence = o.confidence;
  const altText = o.altText;

  if (typeof variantShopifyId !== "string" || variantShopifyId.length === 0) {
    throw new ProviderError("VLM response missing variantShopifyId", 422, "vlm");
  }
  if (typeof color !== "string") {
    throw new ProviderError("VLM response missing color", 422, "vlm");
  }
  if (role !== "HERO" && role !== "GALLERY") {
    throw new ProviderError(`VLM response has invalid role: ${String(role)}`, 422, "vlm");
  }
  if (typeof confidence !== "number" || confidence < 0 || confidence > 1) {
    throw new ProviderError(
      `VLM response has invalid confidence: ${String(confidence)}`,
      422,
      "vlm",
    );
  }
  if (typeof altText !== "string" || altText.length === 0) {
    throw new ProviderError("VLM response missing altText", 422, "vlm");
  }
  return { variantShopifyId, color, role, confidence, altText };
}

function costFromUsage(
  usage: { inputTokens: number; outputTokens: number },
  inputPerMtok: number,
  outputPerMtok: number,
): number {
  const dollars =
    (usage.inputTokens / 1_000_000) * inputPerMtok +
    (usage.outputTokens / 1_000_000) * outputPerMtok;
  return Math.max(1, Math.ceil(dollars * 100));
}

// ─────────────────────────────────────────────────────────────────────────
// Adapter
// ─────────────────────────────────────────────────────────────────────────

export class LiveVlmAdapter implements VlmAdapter {
  async classifyVariant(input: VlmInput): Promise<{
    productShopifyId: string;
    variantShopifyId: string;
    color: string;
    role: "HERO" | "GALLERY";
    confidence: number;
    altText: string;
    costCents: number;
  }> {
    if (input.variantTargets.length === 0) {
      throw new ProviderError("variantTargets must be non-empty", 422, "vlm");
    }
    const deps = resolveDeps();
    const log = deps.log ?? (() => {});
    const prompt = buildPrompt(input);

    // Only references with an actual swatch image become grounding images;
    // hex-only references ride the prompt text (see buildPrompt).
    const colorRefUrls = await Promise.all(
      (input.colorReferences ?? [])
        .filter((c): c is typeof c & { imageR2Key: string } => Boolean(c.imageR2Key))
        .map((c) => deps.signGet(c.imageR2Key, { ttlSeconds: 3600 })),
    );

    // Primary: Gemini (RPM-limited).
    let result: TransportResult;
    let inputPerMtok = GEMINI_INPUT_COST_PER_MTOK;
    let outputPerMtok = GEMINI_OUTPUT_COST_PER_MTOK;
    try {
      result = await deps.limiters.gemini.schedule(() =>
        deps.geminiTransport({
          prompt,
          imageUrl: input.imageUrl,
          colorRefUrls,
          responseSchema: GEMINI_RESPONSE_SCHEMA,
        }),
      );
    } catch (geminiErr) {
      // Circuit breaker: Gemini threw → fall back to OpenAI ONCE (ADR 0003).
      log(`vlm: Gemini failed (${toProviderError(geminiErr, "gemini").statusCode}); engaging OpenAI fallback`);
      inputPerMtok = OPENAI_INPUT_COST_PER_MTOK;
      outputPerMtok = OPENAI_OUTPUT_COST_PER_MTOK;
      result = await deps.limiters.openai.schedule(() =>
        deps.openaiTransport({ prompt, imageUrl: input.imageUrl, colorRefUrls }),
      );
    }

    const parsed = validateResponse(result.json);

    // Map the picked variantShopifyId back to its target to recover the
    // product id. If the model returned an id outside the candidate set, fall
    // back to the first target's product (and keep the model's confidence — the
    // worker still routes a low confidence to review).
    const matched =
      input.variantTargets.find((v) => v.variantShopifyId === parsed.variantShopifyId) ??
      input.variantTargets[0];

    return {
      productShopifyId: matched.productShopifyId,
      variantShopifyId: matched.variantShopifyId,
      color: parsed.color,
      role: parsed.role,
      confidence: parsed.confidence,
      altText: parsed.altText,
      costCents: costFromUsage(result.usage, inputPerMtok, outputPerMtok),
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Error mapping
// ─────────────────────────────────────────────────────────────────────────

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

// ─────────────────────────────────────────────────────────────────────────
// Production transports (golden-set only; mocked in CI). Provider keys never
// enter logs (we only ever log status codes, never the key).
// ─────────────────────────────────────────────────────────────────────────

const defaultGeminiTransport: LiveVlmDeps["geminiTransport"] = async (req) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ProviderError("GEMINI_API_KEY not set", 503, "gemini");
  const ai = new GoogleGenAI({ apiKey: key });
  try {
    // The Gemini Developer API does NOT fetch arbitrary HTTPS URLs via
    // fileData.fileUri (that field is for Files API / GCS URIs only — a signed
    // R2 URL returns 400 "Cannot fetch content from the provided URL", verified
    // against the live API). So we fetch the bytes from R2 ourselves and send
    // them inline as base64. This is the one place VLM source bytes traverse
    // this process; the OpenAI fallback below still passes URLs (OpenAI fetches
    // them server-side).
    const parts = [
      { text: req.prompt },
      await fetchInlineImagePart(req.imageUrl),
      ...(await Promise.all(req.colorRefUrls.map((url) => fetchInlineImagePart(url)))),
    ];
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: [{ role: "user", parts }],
      config: {
        responseMimeType: "application/json",
        responseSchema: req.responseSchema as object,
      },
    });
    const text = response.text ?? "";
    const usage = response.usageMetadata;
    return {
      json: safeJsonParse(text),
      usage: {
        inputTokens: usage?.promptTokenCount ?? 0,
        outputTokens: usage?.candidatesTokenCount ?? 0,
      },
    };
  } catch (err) {
    throw toProviderError(err, "gemini");
  }
};

const defaultOpenaiTransport: LiveVlmDeps["openaiTransport"] = async (req) => {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new ProviderError("OPENAI_API_KEY not set", 503, "openai");
  const client = new OpenAI({ apiKey: key });
  try {
    const completion = await client.chat.completions.create({
      model: OPENAI_MODEL,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                req.prompt +
                '\nRespond as JSON: {"variantShopifyId","color","role","confidence","altText"}.',
            },
            { type: "image_url", image_url: { url: req.imageUrl } },
            ...req.colorRefUrls.map(
              (url) => ({ type: "image_url" as const, image_url: { url } }),
            ),
          ],
        },
      ],
    });
    const text = completion.choices[0]?.message?.content ?? "";
    return {
      json: safeJsonParse(text),
      usage: {
        inputTokens: completion.usage?.prompt_tokens ?? 0,
        outputTokens: completion.usage?.completion_tokens ?? 0,
      },
    };
  } catch (err) {
    throw toProviderError(err, "openai");
  }
};

// Longest-edge cap for images handed to Gemini. Gemini tiles images at ~768px
// and variant classification needs no more than ~1568px, so sending a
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
// is untouched; bg-removal still mattes at full resolution. withoutEnlargement
// makes the resize a no-op for already-small color-ref swatches. If the resize
// fails (corrupt/odd image), we log and fall back to the original bytes rather
// than turn a classifiable image into an avoidable provider error.
async function fetchInlineImagePart(
  url: string,
  log: (line: string) => void = () => {},
): Promise<{ inlineData: { data: string; mimeType: string } }> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw toProviderError(err, "gemini");
  }
  if (!res.ok) {
    throw new ProviderError(`fetch ${res.status} for image`, res.status, "gemini");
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
    log(`vlm: image resize failed (${message}); sending original bytes`);
    const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
    return { inlineData: { data: original.toString("base64"), mimeType } };
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Return a non-object so validateResponse throws a permanent 422 (a
    // re-call would return the same unparseable text).
    return null;
  }
}
