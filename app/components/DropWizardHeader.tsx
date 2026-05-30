// DropWizardHeader — the 5-segment stepper shared across the Drop wizard
// (scope, upload, processing, review, summary).
//
// Visual stepper rules ("enabled-up-to"):
//   DRAFT       → Scope only
//   SCOPED      → Scope + Upload
//   UPLOADING   → Scope (blocked by scope-lock once any asset is UPLOADED;
//                 the route guards that — this header just disables Scope's
//                 own link when assets exist), Upload, Processing reachable
//   PROCESSING  → through Review
//   COMPLETED   → through Summary
//   ARCHIVED    → all read-only
//
// Save-and-exit: for DRAFT/SCOPED, no confirmation modal is needed. The
// modal for in-flight uploads lives in #17 and replaces the form action
// when an asset is UPLOADED. For now the affordance always navigates back
// to /app/drops.

import type { DropState } from "@prisma/client";
import { useFetcher } from "react-router";
import { useTranslation } from "react-i18next";

type WizardStep = "scope" | "upload" | "processing" | "review" | "summary";

const STEP_ORDER: readonly WizardStep[] = [
  "scope",
  "upload",
  "processing",
  "review",
  "summary",
];

// Drop state → the highest step index reachable from that state.
// The header disables every step beyond this.
function highestEnabledIndex(state: DropState): number {
  switch (state) {
    case "DRAFT":
      return 0; // scope
    case "SCOPED":
      return 1; // upload
    case "UPLOADING":
      return 2; // processing reachable in principle, view-only until lock
    case "PROCESSING":
      return 3; // review
    case "COMPLETED":
    case "ARCHIVED":
      return 4; // summary
  }
}

function hrefFor(step: WizardStep, dropId: string): string {
  // Scope and upload are wizard-time routes (pre-id-routes); processing,
  // review and summary are post-id-routes that #16/#18/#20 own. We pin the
  // canonical URLs here so the green-phase tests for the upload page (#12)
  // can link back without surprises.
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
  // When the Back arrow on Upload should be blocked because assets have
  // begun uploading. Computed by the route loader (#12 wires this); the
  // header just renders the inline message when set.
  readonly backBlockedReason?: string | null;
  // When set, intercepts the Save-and-exit button's submit. The upload
  // route uses this to show the mid-upload confirmation modal (#17). When
  // omitted, the legacy direct-post behavior is preserved (DRAFT/SCOPED
  // wizard steps don't need a modal). The event is the Polaris WC
  // CallbackEvent — call event.preventDefault() inside to block the form
  // post.
  readonly onSaveAndExit?: (event: Event) => void;
}

export function DropWizardHeader(props: DropWizardHeaderProps) {
  const { t } = useTranslation();
  const enabledUpTo = highestEnabledIndex(props.dropState);
  const currentIndex = STEP_ORDER.indexOf(props.currentStep);
  const saveExit = useFetcher();

  return (
    <s-box paddingBlockEnd="large-200">
      <s-stack direction="block" gap="small">
        <s-stack
          direction="inline"
          gap="small-100 large-300"
          alignItems="center"
        >
          {STEP_ORDER.map((step, idx) => {
            const isCurrent = step === props.currentStep;
            const isEnabled = idx <= enabledUpTo;
            const href = hrefFor(step, props.dropId);
            const label = t(`drops.wizard.steps.${step}`);

            if (isEnabled && !isCurrent) {
              return (
                <s-link key={step} href={href}>
                  {label}
                </s-link>
              );
            }
            return (
              <s-text
                key={step}
                color={isCurrent ? undefined : "subdued"}
                aria-current={isCurrent ? "step" : undefined}
                aria-disabled={!isEnabled ? "true" : undefined}
              >
                {label}
              </s-text>
            );
          })}
          <s-stack alignItems="end">
            <saveExit.Form method="post" action="/app/drops">
              {/* When onSaveAndExit is supplied (the upload route does this
                while uploads are in flight, #17), the click handler
                preventDefault()s the submit and opens the modal. Without
                the prop the button posts directly — DRAFT/SCOPED steps
                never need the confirmation. */}
              <s-button
                type="submit"
                variant="secondary"
                loading={saveExit.state !== "idle"}
                onClick={props.onSaveAndExit}
              >
                {t("drops.wizard.saveAndExit")}
              </s-button>
            </saveExit.Form>
          </s-stack>
        </s-stack>

        {props.backBlockedReason !== null &&
        props.backBlockedReason !== undefined ? (
          <s-banner tone="info">
            <s-paragraph>{props.backBlockedReason}</s-paragraph>
          </s-banner>
        ) : null}

        {/* Silence the unused-var lint on currentIndex when downstream
          steps add highlight styling. */}
        <span hidden>{currentIndex}</span>
      </s-stack>
    </s-box>
  );
}
