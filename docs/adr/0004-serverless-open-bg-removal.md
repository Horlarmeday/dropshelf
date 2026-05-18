# ADR 0004: Serverless BiRefNet/BRIA + sharp for Background Removal

**Status:** Accepted
**Date:** 2026-05-17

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
