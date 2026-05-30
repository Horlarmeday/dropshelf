// SaveAndExitModal — the mid-upload confirmation modal (issue #17).
//
// Always-mounted <s-modal> with a stable `id`. The parent controls visibility
// via the App Bridge JS API (`shopify.modal.show(id)` / `shopify.modal.hide(id)`)
// from useAppBridge(), NOT via imperative method calls on a ref. This is the
// canonical control surface documented by Shopify; we burned multiple HITL
// rounds learning the hard way that direct showOverlay()/hideOverlay()
// from a ref leaves the WC in a half-bootstrapped state where the dismiss
// icon doesn't work and events don't fire.
//
// Slot rules (also documented, also learned the hard way):
//   - `slot="primary-action"` — exactly one button, `variant="primary"`.
//     A destructive primary uses `variant="primary" tone="critical"` (mirrors
//     Shopify's own "Delete product?" example).
//   - `slot="secondary-actions"` — buttons with `variant="secondary"` or
//     `variant="auto"` only. Any other variant gets silently dropped by the
//     WC's slot validator, which is why our "Exit and discard pending"
//     button vanished when we previously put a primary-toned button there.
//
// Buttons close the modal via `command="--hide"` + `commandFor=<modal-id>`.
// onClick still fires (for the side effects — discard fetch, navigation
// stash, etc.) and runs alongside the WC's own close command.
//
// Two button states:
//   1. Decision view: "Exit and discard pending" (destructive primary) +
//      "Wait for uploads to finish" (secondary).
//   2. Waiting view: just "Cancel waiting" (secondary, command="--hide")
//      so the merchant is never trapped. The Wait useEffect in the parent
//      drives the auto-close when uploads drain.

import { useTranslation } from "react-i18next";

export const SAVE_AND_EXIT_MODAL_ID = "save-and-exit-modal";

export interface SaveAndExitModalProps {
  /** Number of files currently mid-XHR upload (from UploadController state). */
  readonly uploadingCount: number;
  /**
   * Number of files captured AT MODAL OPEN that were status === "queued".
   * Pinned by the parent so the count and the discard payload reflect the
   * same set even if a file transitions queued→uploading during the wait.
   */
  readonly pendingCount: number;
  /**
   * True after the user clicked "Wait for uploads to finish" — the modal
   * switches to the waiting view (live count, no decision buttons). The
   * parent flips this back to false on actual navigation.
   */
  readonly waiting: boolean;
  /** Click handler for the secondary button ("Wait for uploads to finish"). */
  readonly onWait: () => void;
  /** Click handler for the destructive primary ("Exit and discard pending"). */
  readonly onDiscard: () => void;
  /** Click handler for the waiting-view "Cancel waiting" escape hatch. */
  readonly onCancelWait: () => void;
  /**
   * Fired by <s-modal>'s `hide` event. Use this — not the click handlers —
   * as the navigation seam, because every close path (button command,
   * dismiss icon, Escape, backdrop click) fires `hide`. The button onClicks
   * only run if the merchant uses that specific path.
   */
  readonly onHide?: () => void;
  /**
   * Fired by <s-modal>'s `afterhide` event. The WC has fully closed and
   * App Bridge has un-dimmed the admin chrome that sits outside our iframe.
   * Safe to navigate from here.
   */
  readonly onAfterHide?: () => void;
}

export function SaveAndExitModal(props: SaveAndExitModalProps) {
  const { t } = useTranslation();

  // Headline is stable text in the waiting view — the live count belongs
  // in the body so the title doesn't shimmer "5… 4… 3… uploads still in
  // progress" or end with a misleading "Waiting for 0 uploads to finish"
  // flash at the moment of close.
  const headline = props.waiting
    ? t("drops.upload.saveAndExit.waitingHeadline")
    : t("drops.upload.saveAndExit.headline", {
        count: props.uploadingCount + props.pendingCount,
        uploading: props.uploadingCount,
        pending: props.pendingCount,
      });

  const body = props.waiting
    ? t("drops.upload.saveAndExit.waitingProgress", {
        count: props.uploadingCount,
      })
    : t("drops.upload.saveAndExit.body", {
        count: props.pendingCount,
        pending: props.pendingCount,
      });

  return (
    <s-modal
      id={SAVE_AND_EXIT_MODAL_ID}
      heading={headline}
      accessibilityLabel={headline}
      onHide={props.onHide}
      onAfterHide={props.onAfterHide}
    >
      <s-paragraph>{body}</s-paragraph>

      {props.waiting ? (
        // Waiting view: only an escape hatch so the merchant is never trapped.
        // The Wait useEffect in the parent watches uploadState and will
        // auto-fire shopify.modal.hide() once uploads drain.
        <s-button
          slot="secondary-actions"
          variant="secondary"
          commandFor={SAVE_AND_EXIT_MODAL_ID}
          command="--hide"
          onClick={props.onCancelWait}
        >
          {t("drops.upload.saveAndExit.cancelWaitButton")}
        </s-button>
      ) : (
        <>
          {/* Destructive primary: the documented Polaris pattern (mirrors
            the "Delete product?" example in Shopify docs). variant="primary"
            with tone="critical" goes in the primary-action slot. */}
          <s-button
            slot="primary-action"
            variant="primary"
            tone="critical"
            commandFor={SAVE_AND_EXIT_MODAL_ID}
            command="--hide"
            onClick={props.onDiscard}
          >
            {t("drops.upload.saveAndExit.discardButton")}
          </s-button>
          {/* Wait is the de-emphasized choice (the merchant stays on the
            page) so it goes in secondary-actions as `variant="secondary"`.
            No command="--hide" — clicking Wait switches the modal to the
            waiting view; the modal stays open. */}
          <s-button
            slot="secondary-actions"
            variant="secondary"
            onClick={props.onWait}
          >
            {t("drops.upload.saveAndExit.waitButton")}
          </s-button>
        </>
      )}
    </s-modal>
  );
}
