// StageRow — one per-stage row on the Processing screen's Pipeline stages
// section (issue #16).
//
// Three visual states:
//
//   completed:  [✓]  Label                                            done/total
//   active:     [⏳]  Label   ──────── progress bar ────────           done/total
//   upcoming:   [○]  Label                                            0/total
//
// Status is derived by the parent route from the live cumulative counts:
//   done === 0           → upcoming
//   done >= total        → completed
//   0 < done < total     → active
//
// The pipeline runs stages in parallel, so multiple stages can be "active"
// at the same time — every one with in-flight work expands to show its bar.
//
// Layout bug fix (pre-redesign rendering bug, see project_polaris_layout_rules):
// the previous version used <s-stack direction="inline"> with a child set to
// inlineSize="100%". The bar's 100% + sibling minInlineSize values
// overflowed the inline stack, which wrapped to three vertical lines.
// s-stack exposes no flex-grow control. The Polaris-blessed primitive for
// "label · stretch · trailing" rows is s-grid with
// gridTemplateColumns="auto 1fr auto" — used widely in the official
// patterns (resource-list, details template).

import { ProgressBar } from "./ProgressBar";

export type StageRowStatus = "completed" | "active" | "upcoming";

export interface StageRowProps {
  readonly label: string;
  readonly done: number;
  readonly total: number;
  readonly status: StageRowStatus;
}

// Marker is rendered in a fixed 20×20 box so the label column starts at
// the same x-coordinate regardless of which icon/spinner/placeholder sits
// inside. Keeps the three stages visually aligned as their states change.
function StatusMarker({ status, label }: { status: StageRowStatus; label: string }) {
  return (
    <s-box inlineSize="20px" blockSize="20px">
      <s-stack
        direction="block"
        alignItems="center"
        justifyContent="center"
        inlineSize="100%"
        blockSize="100%"
      >
        {status === "completed" && (
          <s-icon type="check-circle" tone="success" />
        )}
        {status === "active" && (
          <s-spinner size="base" accessibilityLabel={`${label} in progress`} />
        )}
        {status === "upcoming" && (
          // Hollow rounded-square chip — same shape vocabulary as the
          // wizard stepper's upcoming bubble, just smaller.
          <s-box
            inlineSize="12px"
            blockSize="12px"
            borderRadius="large-200"
            background="transparent"
            border="base"
          />
        )}
      </s-stack>
    </s-box>
  );
}

export function StageRow({ label, done, total, status }: StageRowProps) {
  const countText = `${done}/${total}`;

  // Active rows are full-width grid rows with a stretchy bar. Completed
  // and upcoming rows skip the bar entirely — the count alone communicates
  // the state (and the marker carries the qualitative cue). This keeps
  // the section compact when most stages are done or untouched.
  if (status === "active") {
    return (
      <s-grid
        gridTemplateColumns="auto 1fr auto"
        gap="base"
        alignItems="center"
      >
        <s-stack direction="inline" gap="small-100" alignItems="center">
          <StatusMarker status={status} label={label} />
          <s-text type="strong">{label}</s-text>
        </s-stack>
        <ProgressBar
          value={done}
          max={total}
          size="small"
          accessibilityLabel={label}
        />
        <s-text color="subdued">{countText}</s-text>
      </s-grid>
    );
  }

  // Collapsed states (completed | upcoming): marker + label on the left,
  // count pinned right. No progress bar. Two-column grid does the same
  // "stretchy middle, pinned trailing" job without the middle visual.
  return (
    <s-grid
      gridTemplateColumns="1fr auto"
      gap="base"
      alignItems="center"
    >
      <s-stack direction="inline" gap="small-100" alignItems="center">
        <StatusMarker status={status} label={label} />
        <s-text color={status === "upcoming" ? "subdued" : undefined}>
          {label}
        </s-text>
      </s-stack>
      <s-text color="subdued">{countText}</s-text>
    </s-grid>
  );
}
