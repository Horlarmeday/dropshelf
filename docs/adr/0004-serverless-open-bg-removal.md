# ADR 0004: Serverless BiRefNet/BRIA + sharp for Background Removal

**Status:** Accepted
**Date:** 2026-05-17

> **Amendment (2026-05-25): the Photoroom fallback is $0.10/call, not $0.02.**
> The original "Photoroom = $0.020" figure (and the assumption that the fallback
> stayed near it) was wrong. The code calls Photoroom's **v2 `/edit` (Image
> Editing API)** endpoint — required because v2 is the only Photoroom path that
> pulls a remote R2 URL (v1 remove-bg is POST-only multipart, which would force
> bytes through Fly). Photoroom bills v2 `/edit` at its **API "Plus" tier =
> $0.10/call**, 5× the assumed $0.02. (Photoroom's *API* billing tiers
> Basic/Plus/Enterprise are a distinct product line from its *consumer-app*
> plans Free/Pro/Max/Ultra; DropShelf is billed on the API line.)
>
> **The decision (serverless-primary + Photoroom-fallback) is unchanged.** What
> changes is the economics: the fallback is now the single most expensive
> operation in the pipeline, so the **fallback fire-rate** — not the per-call
> primary cost — is the dominant lever on blended per-image cost. The fallback
> trigger (`confidenceFromCoverage(coverage) < 0.5`) keys off alpha *coverage*,
> which measures subject-size-in-frame, not matte cleanliness, so it likely
> over-fires on legitimately small/large garments. Decision: **instrument the
> fire-rate + win-rate before tuning** (persist `mattingCoverage`,
> `fallbackFired`, `fallbackWon` on `Asset`; aggregate via #27), then decide
> whether to decouple the fallback trigger (a real matte-quality signal) from the
> review-routing trigger. `PHOTOROOM_COST_CENTS` corrected 2 → 10 so `costCents`,
> the <35% cost/revenue success bar, and the $50/shop/day alert stop
> under-counting the most expensive op by 5×. See CONTEXT.md "Cost Monitoring".

## Context

The exec summary budgeted ~$0.020/image for background removal, modeled on Photoroom API pricing. This is the largest single variable cost line item — collapsing it directly improves gross margin across all tiers.

Two cheaper paths exist:
1. **Managed serverless GPU running open models** (Replicate, fal.ai with BiRefNet or BRIA RMBG-2.0): ~$0.003–0.005/image, no ops burden, apparel-grade matting quality.
2. **Self-hosted GPU** (Modal, RunPod): ~$0.0005/image at scale but requires real ops investment.

`sharp` (the Node image-processing library) is **not** a substitute for AI matting — it cannot do alpha-matting on photographs with non-uniform backgrounds. It *is* the right tool for the deterministic pre/post steps: resize, format conversion, canvas compositing of the matted subject onto a brand-preset background.

## Decision

Pipeline:
1. **sharp (local)** — resize, format normalize.
2. **Serverless open VLM via fal.ai or Replicate** — primary matting (BiRefNet or BRIA RMBG-2.0). Specific provider chosen on latency/cost data during build.
3. **sharp (local)** — composite matted subject onto brand-preset canvas, finalize output.
4. **Photoroom API** — fallback only, invoked when primary returns low-quality mask (detected via alpha-channel coverage heuristic) or errors.

## Consequences

**Positive**
- Variable BG-removal cost drops from ~$0.020 to ~$0.005/image (~4×).
- Total per-image variable cost drops from $0.025 to ~$0.010; Starter plan gross margin rises from 74.5% to ~90%.
- No GPU ops burden.
- Fallback path preserves quality floor.

**Negative**
- Two providers integrated (primary serverless + Photoroom fallback) — two integrations to maintain.
- Open models may regress on unusual fabrics (sheer, reflective metallic) where Photoroom's commercial model is tuned harder.
- Latency variance higher on serverless cold starts than Photoroom's predictable API.

## Alternatives considered

- **Photoroom exclusively**: simpler, 4× more expensive, original plan.
- **Self-host on Modal/RunPod**: cheapest at scale but premature ops investment for MVP.
- **sharp alone with thresholding**: only works on clean uniform backgrounds; fails on on-model shots.
