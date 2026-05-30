// SaveAndExitModal — the mid-upload confirmation modal (issue #17).
//
// Wraps Polaris's <s-modal> with the exact copy from the issue spec. Shown
// only when the merchant clicks Save-and-exit while there are uploads in
// flight (uploadingCount > 0) or queued (pending > 0); otherwise the
// DropWizardHeader's form posts directly and this modal never mounts.
//
// Two paths:
//
//   1. "Wait for uploads to finish" (primary). The modal stays open and
//      switches to a "waiting…" view that ticks down as uploads complete.
//      When the count hits zero AND there are no queued files left, the
//      parent navigates to /app/drops. The queued-IDs snapshot is taken
//      AT MODAL OPEN (in the parent) — see app.drops.new.upload.tsx — so
//      a file that flips queued→uploading during the wait isn't deleted.
//
//   2. "Exit and discard pending" (critical). The parent calls
//      /app/api/drops/:dropId/discard-pending with the snapshot IDs and
//      navigates immediately. In-flight uploads keep running in the
//      background — UploadController.destroy() is NOT called here; the
//      issue explicitly forbids aborting (wastes bandwidth, risks
//      partial R2 objects).
//
// This component is a thin presentation layer. It does not own any state
// beyond what's passed in; the snapshot logic, the wait-and-navigate loop,
// and the discard-pending fetch all live in the upload route.

import { useTranslation } from "react-i18next";
import { useEffect, useRef } from "react";

type SModalElement = HTMLElementTagNameMap["s-modal"];

export interface SaveAndExitModalProps {
  /** Drives the underlying <s-modal>'s show/hide. */
  readonly open: boolean;
  /** Fired when the user dismisses the modal (Escape, backdrop). */
  readonly onClose: () => void;
  /**
   * Fired AFTER <s-modal>'s `afterhide` event — i.e. after the modal has
   * fully closed AND App Bridge has un-dimmed the admin chrome that sits
   * outside our iframe. Navigate from here, never from inside the click
   * handler: synchronous navigation unmounts the modal element before
   * `afterhide` can fire, App Bridge never sees the un-dim signal, and
   * the destination page renders under a stuck chrome overlay.
   */
  readonly onAfterHide?: () => void;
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
   * switches to the waiting view (live count, no buttons). The parent flips
   * this back to false on actual navigation.
   */
  readonly waiting: boolean;
  /** Click handler for the primary button ("Wait for uploads to finish"). */
  readonly onWait: () => void;
  /** Click handler for the critical button ("Exit and discard pending"). */
  readonly onDiscard: () => void;
}

export function SaveAndExitModal(props: SaveAndExitModalProps) {
  const { t } = useTranslation();
  const ref = useRef<SModalElement | null>(null);

  // Drive the imperative show/hide. <s-modal> is a Polaris WC popover —
  // `open` is the React-shaped prop we expose; under the hood we call the
  // element's showOverlay()/hideOverlay() methods. We do this in an effect
  // so it runs after the element is in the DOM (the ref is null on first
  // render).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (props.open) {
      el.showOverlay?.();
    } else {
      el.hideOverlay?.();
    }
  }, [props.open]);

  const headline = t("drops.upload.saveAndExit.headline", {
    count: props.uploadingCount + props.pendingCount,
    uploading: props.uploadingCount,
    pending: props.pendingCount,
  });

  const body = t("drops.upload.saveAndExit.body", {
    count: props.pendingCount,
    pending: props.pendingCount,
  });

  const waitingCopy = t("drops.upload.saveAndExit.waitingProgress", {
    count: props.uploadingCount,
  });

  return (
    // The `accessibilityLabel` attribute is REQUIRED by <s-modal> (per the
    // Polaris WC docs). Without it the element silently degrades: the
    // runtime doesn't bootstrap its <dialog>, hideOverlay() becomes a no-op
    // returning undefined, and the show/hide/afterhide events never fire.
    // We caught this when a Discard click did nothing and the in-browser
    // diagnostic showed `m.hideOverlay()` returning `undefined` with zero
    // events. Always supply both `heading` (visible) and `accessibilityLabel`
    // (screen-reader override of heading per the docs).
    <s-modal
      ref={ref}
      heading={headline}
      accessibilityLabel={headline}
      onHide={props.onClose}
      onAfterHide={props.onAfterHide}
    >
      {props.waiting ? (
        <s-paragraph>{waitingCopy}</s-paragraph>
      ) : (
        <s-paragraph>{body}</s-paragraph>
      )}
      {/* Action buttons live in the documented slots — the WC manages
        layout, hierarchy, and focus order for slotted actions. Putting them
        in the body (as I tried first) renders them but may not wire the
        Polaris button click semantics correctly. Hide both buttons in the
        waiting view: the merchant chose Wait and has no decision left to
        make until the queue drains. */}
      {!props.waiting && (
        <s-button
          slot="primary-action"
          variant="primary"
          onClick={props.onWait}
        >
          {t("drops.upload.saveAndExit.waitButton")}
        </s-button>
      )}
      {!props.waiting && (
        <s-button
          slot="secondary-actions"
          variant="primary"
          tone="critical"
          onClick={props.onDiscard}
        >
          {t("drops.upload.saveAndExit.discardButton")}
        </s-button>
      )}
    </s-modal>
  );
}
