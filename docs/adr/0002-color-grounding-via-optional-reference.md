# ADR 0002: Color Grounding via Optional Reference Swatch / Hex

**Status:** Accepted
**Date:** 2026-05-17

## Context

The VLM's hardest classification problem is matching a photo's apparent color to a Shopify variant's color *label* (a string like "Sage" or "Cream"). The label alone gives no visual ground truth; brand-specific color names (e.g., "Atlas Green") have no shared meaning. White-balance variation between shoots makes pure-image classification fragile. Phase 2 of the roadmap explicitly stress-tests this on cream/ivory/off-white.

Without grounding, the platform competes on prompt engineering alone — no defensible moat against larger competitors with the same model access.

## Decision

Each color option on a draft Product may have an attached **color reference**: either an uploaded swatch image or a hex code. The VLM receives this reference alongside the photo and uses it as ground truth.

- Reference is **optional** — products without it fall back to label-only inference and a lower confidence ceiling.
- Reference is **per-Product**, not per-store: "Sage" on Product A and "Sage" on Product B may not be the same dye lot or fabric.
- A confirmed binding (after merchant review) may auto-populate the reference for that color/Product if none exists.

## Consequences

**Positive**
- Defensible accuracy advantage over label-only competitors.
- Compounds over time: every confirmed binding strengthens future matches.
- Optional — does not block first-time use.

**Negative**
- Adds onboarding surface area (color setup step before first Drop).
- Storage and UI for swatches/hex per color per Product.
- "Why did Sage match wrong?" support burden when merchants skip the optional step.

## Alternatives considered

- **Pure label inference**: Cheapest, fragile, no moat.
- **Few-shot from first bound photo**: Self-bootstrapping but cold-start failures pollute the reference pool.
- **Force first-photo confirmation per color per drop**: Robust but adds per-drop friction.
