# ADR 0008: Per-Stage BullMQ Queue Topology

**Status:** Accepted
**Date:** 2026-05-17

## Context

> **Correction (2026-05-24):** the bind stage uses direct `productUpdate` with the R2 signed URL as `originalSource` (Shopify pulls from R2; no `stagedUploadsCreate`, bytes never traverse Fly), not the staged-upload flow named below. Queue topology is unaffected.

The pipeline has three external-dependency stages: BG removal (fal.ai/Replicate), classification (Gemini), and Shopify binding (`stagedUploadsCreate` + `productVariantAppendMedia`). Each has different concurrency limits, retry semantics, and failure characteristics:

| Stage | Concurrency | Retry safety | Failure isolation |
|---|---|---|---|
| BG removal | High (fal.ai handles 10+ parallel) | Safe to retry (idempotent with key) | Provider outage affects only this stage |
| Classify (VLM) | Medium (Gemini RPM caps) | Safe to retry (deterministic with same prompt + seed) | Provider rate limits affect throughput |
| Bind-Shopify | Low (cost-based GraphQL throttle) | Side-effectful; needs dedup-check before retry | Affects merchant-visible state |

A single queue handling all three stages cannot tune these independently: a slow Shopify mutation stalls fast BG-removal jobs; provider rate limits force conservative settings across all stages.

## Decision

Three BullMQ queues, one per stage:

- **`bg-removal`** — BG removal jobs. High concurrency. Idempotency keys. Retry: 3 attempts, exponential backoff.
- **`classify`** — VLM classification jobs. Medium concurrency. Retry: 3 attempts. Generates alt-text in same call.
- **`bind-shopify`** — Shopify CDN upload + `productVariantAppendMedia` mutations. Low concurrency. Retry: 1 attempt + manual reconciliation. Pre-write dedup check via `Binding.shopifyMediaId`.

A successful job in stage N enqueues a job in stage N+1. Failures land in BullMQ's failed-jobs set and are retried per stage policy; persistent failures surface in the Review Queue (see Q15).

A fourth queue **`ops`** handles non-pipeline work:
- R2 retention purge (daily)
- Failed-job triage / dead-letter handling
- Daily overage aggregation and `appUsageRecordCreate` calls (Q57)
- Monthly credit reset on `currentPeriodEnd` advance

## Consequences

**Positive**
- Each stage's concurrency, retry, and rate-limit policy is independent.
- Provider outages isolate to their stage; downstream queues drain normally.
- Per-queue metrics (depth, throughput, failure rate) make operational health legible.
- Maps cleanly to the `Asset.pipelineStatus` transitions.

**Negative**
- A 200-photo Drop creates 600+ jobs across queues. BullMQ handles this fine but UI dashboards need cross-queue views to see "Drop progress."
- Three queue definitions instead of one; small extra wiring per stage.
- Cross-queue ordering: a fast `bg-removal` followed by slow `classify` produces variable in-Drop ordering. Acceptable — Review Queue order isn't load-bearing.

## Alternatives considered

- **Single queue with typed jobs**: simplest; loses independent tuning.
- **Per-provider queues** (gemini, falai, shopify): aligns with rate limits but misaligned with stage-specific retry semantics (idempotent vs side-effectful).
- **Per-stage + workflow engine (Temporal, Inngest)**: durable workflows would simplify retry/reconciliation logic but adds a major dependency for MVP volume.
