# ADR 0003: Gemini 2.5 Flash as Primary VLM from MVP

**Status:** Accepted
**Date:** 2026-05-17

## Context

The exec summary proposed GPT-4o-mini for MVP with a later migration to Gemini for cost reasons. This staged plan assumes:
1. GPT-4o-mini's structured-output reliability outweighs Gemini's
2. Migration cost is lower than the cost of running GPT longer

Both assumptions look weak under scrutiny:
- Gemini 2.5 Flash now supports structured output (`responseSchema`) with comparable reliability for the schema sizes DropShelf needs (variant ID + color match + role + confidence).
- VLM migration is expensive: prompt re-tuning, confidence-threshold recalibration, re-running accuracy regression tests, dual maintenance during transition.
- DropShelf is greenfield: no installed base lock-in to GPT.
- Cost gap (~70%) compounds across thousands of merchants.

## Decision

Use **Gemini 2.5 Flash** as the primary VLM from day one.

OpenAI (GPT-4o-mini) is integrated as a **circuit-breaker fallback** only, triggered on Gemini outage or sustained error rate, never as default. The fallback path's prompt schema is kept in sync but considered emergency-only.

## Consequences

**Positive**
- Lower per-image VLM cost from launch than GPT-4o-mini on a typical 1024² photo. (The original "~$0.0006 vs ~$0.003" used a stale Gemini input rate; see correction note below.)
- No future migration project.
- Single primary model = single accuracy tuning loop.

**Negative**
- Slightly less mature structured-output ecosystem than OpenAI (mitigated by schema validation layer).
- Vendor concentration risk on Google (mitigated by OpenAI fallback).
- Existing exec summary cost table needs revision (variable cost basis drops; gross margin improves).

## Alternatives considered

- **GPT-4o-mini MVP → Gemini migration**: original plan; pays migration tax for no MVP-stage benefit.
- **Multi-model routing**: premature optimization; route logic before accuracy data is wishful.
- **Self-hosted open VLM**: ops burden and accuracy uncertainty not justified at this stage.

## Correction note (2026-05-25)

The decision stands. Two corrections to figures stated above, found during #15 live-adapter integration:

- **Gemini pricing.** `gemini-2.5-flash` is **$0.30/1M input (text/image/video), $2.50/1M output** (verified at ai.google.dev/gemini-api/docs/pricing). The original cost figures assumed ~$0.075/$0.30 — the legacy *gemini-1.5-flash* rates. Gemini remains cheaper than GPT-4o-mini per typical classify call (the image-token count, not the text rate, dominates), so the relative argument is unchanged; only the absolute numbers were optimistic.
- **Safety gate model.** The VLM stage uses `gemini-2.5-flash`; the **safety gate** uses `gemini-2.5-flash-lite` ($0.10/$0.40) — a two-boolean apparel/safe classification needs no more, and it runs before all other spend.
- **Image handoff.** Gemini's Developer API can't fetch a remote/signed R2 URL via `fileData.fileUri` (Files API / GCS URIs only — returns 400). The worker fetches + downscales (≤1568px) + sends inline base64. OpenAI's `image_url` fallback still fetches URLs server-side.
