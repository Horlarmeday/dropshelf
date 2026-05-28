// StageRow — one per-stage progress row on the Processing screen (issue #16).
//
// label + ProgressBar + "done/total" count, per the wireframe
// (docs/wireframes.md §4). Polaris Web Components for layout/text; the bar is
// the custom ProgressBar (Polaris WC ships no progress-bar element — ADR 0005).

import { ProgressBar } from "./ProgressBar";

export interface StageRowProps {
  readonly label: string;
  readonly done: number;
  readonly total: number;
}

export function StageRow({ label, done, total }: StageRowProps) {
  return (
    <s-stack direction="inline" gap="base" alignItems="center">
      <s-box minInlineSize="180px">
        <s-text>{label}</s-text>
      </s-box>
      <s-box inlineSize="100%">
        <ProgressBar value={done} max={total} size="small" accessibilityLabel={label} />
      </s-box>
      <s-box minInlineSize="72px">
        <s-text color="subdued">
          {done}/{total}
        </s-text>
      </s-box>
    </s-stack>
  );
}
