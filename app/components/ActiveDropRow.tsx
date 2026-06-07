// ActiveDropRow — one in-progress Drop on the home view (#20 redesign).
//
// A single full-width list row: thumbnail · stage label + count · "Started N
// ago" · Open →. Replaces the old tall two-column card whose full black bar +
// "Processing" badge read as contradictory. The stage label (derived from the
// loader's dominant pipeline status, not a photo-count percentage) is the
// source of truth for progress; there is no progress bar.
//
// "Ready to review" / "Needs attention" rows get an emphasized badge tone and
// are sorted to the top of the list by the parent (sortActiveDrops below).
//
// Polaris Web Components only (ADR 0005). i18n via react-i18next.

import { useTranslation } from "react-i18next";

import {
  deriveStage,
  formatRelativeTime,
  isAttentionStage,
  type StageKey,
} from "../lib/drops";
import type { AssetPipelineStatus, DropState } from "@prisma/client";

// The fields ActiveDropRow needs from a home in-progress card. Kept structural
// so the component doesn't import the route's loader type (one-way dependency:
// the route maps its loader data onto this shape).
export interface ActiveDropRowData {
  readonly id: string;
  readonly name: string;
  readonly state: DropState;
  readonly route: string;
  readonly needsReview: boolean;
  readonly dominantStatus: AssetPipelineStatus | null;
  readonly hasFailure: boolean;
  readonly processed: number;
  readonly total: number;
  readonly createdAtIso: string;
  readonly thumbnailUrl: string | null;
}

// s-badge tone per stage. "Ready to review" reuses the caution tone the old
// needs-review badge used (consistency); a bare failure is louder (critical).
// s-badge tone for an attention stage. Only review / failure render a badge;
// in-flight stages use a spinner + strong text instead (see render).
//   readyToReview → "info" (blue): a positive, inviting "ready for you" state —
//     not a warning. Distinct from the table's green "Completed" and from red.
//   needsAttention → "critical" (red): a failure the merchant must resolve.
function attentionTone(stage: StageKey): "info" | "critical" {
  return stage === "needsAttention" ? "critical" : "info";
}

export function ActiveDropRow({ drop }: { drop: ActiveDropRowData }) {
  const { t } = useTranslation();

  const stage = deriveStage({
    state: drop.state,
    dominantStatus: drop.dominantStatus,
    hasFailure: drop.hasFailure,
    needsReview: drop.needsReview,
  });
  const stageLabel = t(`drops.list.stage.${stage}`);
  const attention = isAttentionStage(stage);

  // "N of M" only when there's real progress to show — a freshly SCOPED drop
  // with no assets shows the stage alone, not a hollow "0 of 0".
  const countLabel =
    drop.total > 0
      ? t("drops.list.progressLabel", {
          processed: drop.processed,
          total: drop.total,
        })
      : null;

  const startedAgo = t("drops.list.startedAgo", {
    rel: formatRelativeTime(Date.parse(drop.createdAtIso), Date.now()),
  });

  // Secondary line: a quiet "count · started" — merged onto one row so the card
  // stays compact and the stage headline above it owns the visual weight. The
  // name (usually "Untitled Drop") is appended only when actually set.
  const metaParts = [countLabel, startedAgo];
  if (drop.name) metaParts.push(drop.name);
  const meta = metaParts.filter((p): p is string => p !== null).join(" · ");

  return (
    <s-box
      padding="small-200"
      borderWidth="base"
      borderRadius="base"
      background={attention ? "subdued" : undefined}
    >
      <s-grid gridTemplateColumns="auto 1fr auto" gap="base" alignItems="center">
        <s-thumbnail src={drop.thumbnailUrl || undefined} alt="" size="base" />

        <s-stack direction="block" gap="small-100">
          {/* Stage is the row's anchor: a spinner + strong label for in-flight
            work, or a coloured badge for the states that need the merchant
            (matches the Processing screen's StageRow vocabulary). */}
          <s-stack direction="inline" gap="small-100" alignItems="center">
            {attention ? (
              <s-badge tone={attentionTone(stage)}>{stageLabel}</s-badge>
            ) : (
              <>
                <s-spinner
                  size="base"
                  accessibilityLabel={`${stageLabel} in progress`}
                />
                <s-text type="strong">{stageLabel}</s-text>
              </>
            )}
          </s-stack>
          <s-text color="subdued">{meta}</s-text>
        </s-stack>

        {/* Tertiary so the status — not the action — is the loudest thing. */}
        <s-button href={drop.route} variant="tertiary">
          {t("drops.list.openDrop")}
        </s-button>
      </s-grid>
    </s-box>
  );
}

// Sort active drops so the ones needing the merchant's attention float to the
// top (Ready to review / Needs attention), then by most-recently-started. Pure;
// returns a new array. The parent calls this before mapping to rows.
export function sortActiveDrops<T extends ActiveDropRowData>(
  drops: readonly T[],
): T[] {
  return [...drops].sort((a, b) => {
    const aAttention = isAttentionStage(
      deriveStage({
        state: a.state,
        dominantStatus: a.dominantStatus,
        hasFailure: a.hasFailure,
        needsReview: a.needsReview,
      }),
    );
    const bAttention = isAttentionStage(
      deriveStage({
        state: b.state,
        dominantStatus: b.dominantStatus,
        hasFailure: b.hasFailure,
        needsReview: b.needsReview,
      }),
    );
    if (aAttention !== bAttention) return aAttention ? -1 : 1;
    // Both same attention bucket → newest first.
    return Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso);
  });
}
