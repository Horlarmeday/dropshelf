// Post-Drop Summary — pure math + formatting (issue #20).
//
// computeDropSummary takes the already-aggregated counts (gathered by
// aggregateDropSummary in repository.ts, the only DB-touching file in this
// module) and derives the presentation DTO. Keeping the math pure means the
// time-saved multiplier and the hours formatter are unit-testable without a DB.
//
// Field sources (see repository.aggregateDropSummary):
//   photosProcessed   — Asset count where pipelineStatus IN (BOUND, REJECTED).
//                        FAILED is excluded per the AC's "BOUND + REJECTED".
//   variantsBound     — distinct finalVariantShopifyId across HERO bindings.
//   productsUpdated    — distinct finalProductShopifyId across non-REJECTED
//                        bindings.
//   creditsUsed        — abs(sum(CreditTransaction.delta)) for the Drop where
//                        reason = BG_REMOVAL_DEBIT. Sourced from the Credit
//                        Ledger per CONTEXT.md §Post-Drop Summary + ADR 0001
//                        (credits are the sole usage cap), NOT Asset.costCents.
//   altTextsGenerated  — Binding count where altText is non-null.
//   corrections        — Binding count where reviewState = CORRECTED.

// Fixed minutes-per-photo multiplier. Derived from docs/wireframes.md §1:
//   187 photos → ~3.9 hrs  (187 × 1.25 / 60 = 3.896)
//    62 photos → ~1.3 hrs  ( 62 × 1.25 / 60 = 1.292)
//   234 photos → ~4.8 hrs  (234 × 1.25 / 60 = 4.875)
export const MINUTES_SAVED_PER_PHOTO = 1.25;

export interface DropSummaryAggregate {
  readonly dropName: string;
  readonly photosProcessed: number;
  readonly variantsBound: number;
  readonly productsUpdated: number;
  readonly creditsUsed: number;
  readonly altTextsGenerated: number;
  readonly corrections: number;
}

export interface DropSummary extends DropSummaryAggregate {
  readonly timeSavedMinutes: number;
}

export function computeDropSummary(agg: DropSummaryAggregate): DropSummary {
  return {
    ...agg,
    timeSavedMinutes: agg.photosProcessed * MINUTES_SAVED_PER_PHOTO,
  };
}

// Format a minutes total as a human time-saved label.
//   0      → "0.0 hrs"   (no "~" — there is nothing estimated)
//   5      → "~5 min"    (sub-hour totals read as minutes; "~0.1 hrs" undersold
//                         small drops on the home list — issue #20)
//   234.75 → "~3.9 hrs"  (the "~" matches the wireframe's approximate framing)
//
// The minutes branch checks the ROUNDED minute count, not the raw value, so a
// near-hour total (e.g. 59.7 → rounds to 60) crosses to "~1.0 hrs" rather than
// emitting "~60 min".
export function formatHoursSaved(minutes: number): string {
  if (minutes === 0) return "0.0 hrs";
  // Floor at 1 so any positive sub-minute total still reads as "~1 min".
  const mins = Math.max(1, Math.round(minutes));
  if (mins < 60) {
    return `~${mins} min`;
  }
  const rounded = (minutes / 60).toFixed(1);
  return `~${rounded} hrs`;
}
