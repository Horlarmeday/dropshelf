// DropWizardHeader — the 5-step numbered stepper shared across the Drop wizard
// (scope, upload, processing, review, summary).
//
// Visual model:
//   • Each step renders as a small rounded-square bubble containing its index
//     (1..5), followed by the step label.
//       - Completed:  background="strong"      number="base" (white-on-dark)
//       - Current:    background="strong"      number="base"  +  bold label
//       - Upcoming:   background="transparent"+border="base"   number subdued,
//                     label subdued
//   • Adjacent bubbles are joined by a 1px horizontal line whose background
//     flips at the current step: "strong" between any pair where the LEFT
//     bubble is completed or the current one, "subdued" beyond that.
//   • The whole stepper + Save-and-exit live inside a single bordered s-box
//     so the header has a card on the grey page background rather than
//     floating naked. Save-and-exit sits at the right, push-out via a
//     `s-stack inlineSize="100%" justifyContent="space-between"` row.
//
// Polaris Web Components constraints honored here:
//   • s-box.borderRadius tops out at "large-200" — bubbles are rounded
//     squares, not true circles (ADR 0005 — no inline CSS escape hatches).
//   • s-box.background only accepts 'transparent' | 'subdued' | 'base' |
//     'strong'; we use "strong" for completed/current fill and "subdued" for
//     the connector's upcoming segment.
//   • s-section requires a visible heading we don't want here, so we use
//     a styled s-box as the container instead.
//
// Clickability rules ("enabled-up-to") — unchanged from the previous design:
//   DRAFT       → Scope only
//   SCOPED      → Scope + Upload
//   UPLOADING   → Scope, Upload, Processing reachable (route guards lock)
//   PROCESSING  → through Review
//   COMPLETED   → through Summary
//   ARCHIVED    → all read-only
//
// Save-and-exit: plain s-button + JS navigate (no <Form> wrapper). When the
// caller supplies onSaveAndExit we yield to it — the upload route uses that
// to open the mid-upload confirmation modal (#17).

import type { DropState } from "@prisma/client";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";

type WizardStep = "scope" | "upload" | "processing" | "review" | "summary";

const STEP_ORDER: readonly WizardStep[] = [
  "scope",
  "upload",
  "processing",
  "review",
  "summary",
];

// Drop state → highest step index reachable from that state. The header
// disables every step beyond this.
function highestEnabledIndex(state: DropState): number {
  switch (state) {
    case "DRAFT":
      return 0;
    case "SCOPED":
      return 1;
    case "UPLOADING":
      return 2;
    case "PROCESSING":
      return 3;
    case "COMPLETED":
    case "ARCHIVED":
      return 4;
  }
}

function hrefFor(step: WizardStep, dropId: string): string {
  switch (step) {
    case "scope":
      return `/app/drops/new/scope?dropId=${dropId}`;
    case "upload":
      return `/app/drops/new/upload?dropId=${dropId}`;
    case "processing":
      return `/app/drops/${dropId}/processing`;
    case "review":
      return `/app/drops/${dropId}/review`;
    case "summary":
      return `/app/drops/${dropId}/summary`;
  }
}

export interface DropWizardHeaderProps {
  readonly currentStep: WizardStep;
  readonly dropId: string;
  readonly dropState: DropState;
  readonly backBlockedReason?: string | null;
  readonly onSaveAndExit?: (event: Event) => void;
}

// Per-step rendering state — derived once and reused by both the bubble and
// the connector that trails it.
type StepState = "completed" | "current" | "upcoming";

function stepStateFor(
  idx: number,
  currentIndex: number,
  enabledUpTo: number,
): StepState {
  if (idx === currentIndex) return "current";
  if (idx < currentIndex) return "completed";
  // Steps after the current one are upcoming regardless of enabledUpTo —
  // enabledUpTo only governs clickability, not the visual state.
  return "upcoming";
}

// Bubble: fixed 28x28 rounded square holding the step number. Strong fill
// for completed/current, transparent + border for upcoming.
function StepBubble({ index, state }: { index: number; state: StepState }) {
  const filled = state === "completed" || state === "current";
  return (
    <s-box
      inlineSize="28px"
      blockSize="28px"
      borderRadius="large-200"
      background={filled ? "strong" : "transparent"}
      border={filled ? "none" : "base"}
      padding="none"
    >
      <s-stack
        direction="block"
        alignItems="center"
        justifyContent="center"
        inlineSize="100%"
        blockSize="100%"
      >
        <s-text
          type={state === "current" ? "strong" : undefined}
          color={filled ? "base" : "subdued"}
        >
          {index + 1}
        </s-text>
      </s-stack>
    </s-box>
  );
}

// Connector: 1px-tall, flexible-width line between two bubbles. "Strong"
// background when the LEFT bubble is completed or current (the segment has
// been traversed); "subdued" otherwise.
function StepConnector({ leftState }: { leftState: StepState }) {
  const traversed = leftState === "completed" || leftState === "current";
  return (
    <s-box
      blockSize="1px"
      inlineSize="24px"
      background={traversed ? "strong" : "subdued"}
    />
  );
}

export function DropWizardHeader(props: DropWizardHeaderProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const enabledUpTo = highestEnabledIndex(props.dropState);
  const currentIndex = STEP_ORDER.indexOf(props.currentStep);

  // Save-and-exit click: yield to caller's override (upload route's mid-
  // upload modal in #17) or fall back to a plain navigate.
  const handleSaveAndExit = (event: Event) => {
    if (props.onSaveAndExit) {
      props.onSaveAndExit(event);
      return;
    }
    navigate("/app/drops");
  };

  return (
    <s-box paddingBlockEnd="large-200">
      <s-stack direction="block" gap="base">
        {/* Stepper container — gives the header a card on the grey page bg. */}
        <s-box
          padding="base"
          background="base"
          border="base"
          borderRadius="base"
        >
          <s-stack
            direction="inline"
            gap="base"
            alignItems="center"
            inlineSize="100%"
            justifyContent="space-between"
          >
            {/* Steps row: bubble + label, with a connector between adjacent
              steps. Connectors live in the same inline stack as the steps
              so vertical centering stays automatic. */}
            <s-stack direction="inline" gap="small-100" alignItems="center">
              {STEP_ORDER.map((step, idx) => {
                const state = stepStateFor(idx, currentIndex, enabledUpTo);
                const isClickable = idx <= enabledUpTo && idx !== currentIndex;
                const href = hrefFor(step, props.dropId);
                const label = t(`drops.wizard.steps.${step}`);

                const labelNode = isClickable ? (
                  <s-link href={href}>{label}</s-link>
                ) : (
                  <s-text
                    type={state === "current" ? "strong" : undefined}
                    color={state === "upcoming" ? "subdued" : undefined}
                    aria-current={state === "current" ? "step" : undefined}
                    aria-disabled={
                      state === "upcoming" && idx > enabledUpTo
                        ? "true"
                        : undefined
                    }
                  >
                    {label}
                  </s-text>
                );

                return (
                  <s-stack
                    key={step}
                    direction="inline"
                    gap="small-100"
                    alignItems="center"
                  >
                    <s-stack
                      direction="inline"
                      gap="small-100"
                      alignItems="center"
                    >
                      <StepBubble index={idx} state={state} />
                      {labelNode}
                    </s-stack>
                    {idx < STEP_ORDER.length - 1 && (
                      <StepConnector leftState={state} />
                    )}
                  </s-stack>
                );
              })}
            </s-stack>

            {/* Save-and-exit pinned right via parent's space-between. */}
            <s-button variant="secondary" onClick={handleSaveAndExit}>
              {t("drops.wizard.saveAndExit")}
            </s-button>
          </s-stack>
        </s-box>

        {props.backBlockedReason !== null &&
        props.backBlockedReason !== undefined ? (
          <s-banner tone="info">
            <s-paragraph>{props.backBlockedReason}</s-paragraph>
          </s-banner>
        ) : null}
      </s-stack>
    </s-box>
  );
}
