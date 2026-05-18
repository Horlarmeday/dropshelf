# ADR 0001: Credits Are the Sole Usage Cap

**Status:** Accepted
**Date:** 2026-05-17

## Context

The original exec summary proposed two parallel caps per plan: a credit cap (e.g., 500 credits/mo) **and** a variant cap (e.g., "up to 150 unique product variants"). These two limits are independent dimensions and can collide unpredictably — a merchant with deep size grids could exhaust the variant cap with credits to spare, while a merchant uploading many angles could exhaust credits without approaching the variant cap.

A credit is debited once per Raw Asset (one photo). The cost driver of the platform is the photo-processing pipeline (BG removal + VLM + alt-text), which scales with photo count, **not** variant count.

## Decision

Plans are gated by credits alone. No variant cap is enforced. Tier differentiation beyond credit volume comes from feature gates (priority queue, watermarks, multi-angle templates).

## Consequences

**Positive**
- Pricing maps directly onto the actual cost driver.
- No "I have credits but can't publish" support burden.
- Fashion brands with deep size runs (XXS–XXXL × 8 colors = 64 variants per Product) are not punished for matching their natural catalog shape.

**Negative**
- Loses a marketing axis ("up to N variants") that some merchants may have parsed quickly.
- Requires alternative tier differentiation via features rather than counts.

## Alternatives considered

- **Keep both caps**: Honest to summary but creates predictable support pain.
- **Cap on Products instead of Variants**: Still a phantom metric uncorrelated with cost.
- **Soft display-only variant figure**: Marketing illustration without enforcement; rejected as misleading.
