// /app/drops/new/upload — issue #12.
//
// The upload step: drop-zone, presign-to-R2 flow, thumbnail grid with per-photo
// progress, live credit estimate, and "Process N photos" CTA.
//
// Loader:
//   1. Authenticate + subscription guard.
//   2. Load the drop by dropId (query param). Redirect DRAFT→scope,
//      PROCESSING/COMPLETED→processing placeholder.
//   3. Return { drop, assets, currentBalance }.
//
// Page renders:
//   - DropWizardHeader at "upload" step.
//   - File-picker drop-zone (empty state: large; populated: compact).
//   - Scope summary banner.
//   - Stats + credit estimate + thumbnail grid (when assets exist).
//   - "Process N photos" primary button (enabled when all assets done).
//   - At < 768px: MobileBlocker only, upload UI hidden.

import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { useState, useCallback, useEffect, useRef } from "react";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { computeBalance } from "../lib/credit-ledger";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import { MAX_OBJECT_SIZE_BYTES, signGet } from "../lib/r2/storage";
import { DropWizardHeader } from "../components/DropWizardHeader";
import { MobileBlocker } from "../components/MobileBlocker";
import { UploadController, type UploadState } from "../components/UploadController";
import { UploadThumb } from "../components/UploadThumb";
import { SaveAndExitModal } from "../components/SaveAndExitModal";
import { rejectReasonMessage } from "../lib/rate-limit/messages";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const { shop } = await requireActiveSubscription({
    shopDomain: session.shop,
    db,
  });

  const url = new URL(request.url);
  const dropId = url.searchParams.get("dropId");
  if (!dropId) {
    return new Response(JSON.stringify({ code: "missing_drop_id" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const drop = await db.drop.findUnique({ where: { id: dropId } });
  if (!drop || drop.shopId !== shop.id) {
    return new Response(JSON.stringify({ code: "drop_not_found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (drop.state === "DRAFT") {
    return new Response(null, {
      status: 302,
      headers: { Location: `/app/drops/new/scope?dropId=${drop.id}` },
    });
  }

  if (
    drop.state === "PROCESSING" ||
    drop.state === "COMPLETED" ||
    drop.state === "ARCHIVED"
  ) {
    return new Response(null, {
      status: 302,
      headers: { Location: `/app/drops/${drop.id}/processing` },
    });
  }

  const assets = await db.asset.findMany({
    where: { dropId: drop.id },
    orderBy: { createdAt: "asc" },
  });

  const repo = new PrismaCreditTransactionRepository(db);
  const currentBalance = await computeBalance(repo, shop.id);

  // Presign a short-lived GET URL for every already-UPLOADED asset so the
  // grid can show a real preview for photos uploaded on a prior visit. Other
  // statuses (PENDING_UPLOAD, FAILED, …) get no preview URL.
  const assetsWithPreview = await Promise.all(
    assets.map(async (a) => ({
      id: a.id,
      pipelineStatus: a.pipelineStatus,
      originalFilename: a.originalFilename,
      mimeType: a.mimeType,
      // Per-reject reason (#54 AC #5). #15 persists not_apparel/unsafe_content
      // on Asset.failureReason for REJECTED assets; we surface it as human
      // microcopy so a single reject is a trust moment, not a dead end. (The
      // richer live per-photo display rides #16's SSE event and lands with
      // #16/#18; this is the reachable surface today.)
      failureMessage:
        a.pipelineStatus === "REJECTED"
          ? rejectReasonMessage(a.failureReason)
          : null,
      previewUrl:
        a.pipelineStatus === "UPLOADED"
          ? await signGet(a.r2KeyRaw, { ttlSeconds: 600 })
          : null,
    })),
  );

  return {
    drop: { id: drop.id, state: drop.state },
    assets: assetsWithPreview,
    currentBalance,
  };
};

export default function DropUploadPage() {
  const data = useLoaderData<typeof loader>() as {
    drop: { id: string; state: string };
    assets: Array<{
      id: string;
      pipelineStatus: string;
      originalFilename: string;
      mimeType: string;
      failureMessage: string | null;
      previewUrl: string | null;
    }>;
    currentBalance: number;
  };
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [uploadState, setUploadState] = useState<UploadState>({
    files: [],
    failedCount: 0,
    uploadingCount: 0,
    doneCount: 0,
    totalCount: 0,
    blockedMessage: null,
  });
  const [controller] = useState(() => new UploadController(data.drop.id));
  const [processing, setProcessing] = useState(false);

  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(max-width: 767px)").matches;
  });

  useEffect(() => {
    const mql = window.matchMedia("(max-width: 767px)");
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mql.addEventListener("change", handler);
    setIsMobile(mql.matches);
    return () => mql.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    const unsub = controller.onStateChange(setUploadState);
    return () => {
      unsub();
      controller.destroy();
    };
  }, [controller]);

  const handleFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      for (const file of files) {
        controller.enqueue(file);
      }
    },
    [controller],
  );

  const handleDropZone = useCallback(
    (e: Event) => {
      // Polaris s-drop-zone exposes selected files as a File[] on
      // currentTarget.files (the DropZone element) — not on the retargeted
      // event.target. value can only be reset to '' (file inputs cannot be
      // set programmatically).
      const target = e.currentTarget as unknown as {
        files: File[] | null;
        value: "" | null;
      };
      const selected = target.files ?? [];
      if (selected.length > 0) {
        const validFiles = selected.filter(
          (f) => f.size <= MAX_OBJECT_SIZE_BYTES,
        );
        if (validFiles.length > 0) {
          handleFiles(validFiles);
        }
        target.value = "";
      }
    },
    [handleFiles],
  );

  const handleProcess = useCallback(async () => {
    if (processing) return;
    setProcessing(true);
    try {
      const res = await fetch(
        `/app/api/drops/${data.drop.id}/process`,
        { method: "POST", headers: { "Content-Type": "application/json" } },
      );
      if (res.ok) {
        navigate(`/app/drops/${data.drop.id}/processing`);
      }
    } finally {
      setProcessing(false);
    }
  }, [data.drop.id, navigate, processing]);

  // ── Save-and-exit modal state (issue #17) ──────────────────────────────
  //
  // Three pieces of state:
  //   * saveExitOpen — whether the modal is mounted/visible.
  //   * saveExitWaiting — true after the user clicks "Wait for uploads to
  //     finish"; the modal switches to its waiting view and the parent
  //     watches uploadState to fire the discard+navigate sequence.
  //   * pendingSnapshotRef — the queued-asset-IDs captured AT MODAL OPEN.
  //     This is the prompt's "snapshot at open" gotcha: if we re-derived
  //     this set at discard time, a file that flipped queued→uploading
  //     during the wait would be mis-deleted.
  const [saveExitOpen, setSaveExitOpen] = useState(false);
  const [saveExitWaiting, setSaveExitWaiting] = useState(false);
  const pendingSnapshotRef = useRef<{
    assetIds: string[];
    pendingCount: number;
  }>({ assetIds: [], pendingCount: 0 });

  // The "close then navigate" synchronization seam. App Bridge dims the
  // admin chrome outside our iframe when an <s-modal> opens and un-dims
  // when the modal fires its `afterhide` event. If we navigate
  // synchronously after setSaveExitOpen(false), React unmounts the modal
  // element before `afterhide` fires — App Bridge never sees the un-dim
  // signal and the destination page renders under a stuck chrome overlay.
  // We stash the post-close navigation here and drain it from the modal's
  // onAfterHide callback, which fires after the WC's close completes.
  const pendingNavigationRef = useRef<(() => void) | null>(null);

  const navigateAwayToDrops = useCallback(() => {
    navigate("/app/drops");
  }, [navigate]);

  const callDiscardPending = useCallback(
    async (assetIds: string[]): Promise<void> => {
      if (assetIds.length === 0) return;
      try {
        await fetch(
          `/app/api/drops/${data.drop.id}/discard-pending`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ assetIds }),
          },
        );
      } catch {
        // Best-effort — the server-side filter (PENDING_UPLOAD only) keeps
        // this safe to retry; for #17 we don't surface the error to the
        // merchant because they're navigating away regardless.
      }
    },
    [data.drop.id],
  );

  const handleSaveAndExitClick = useCallback(
    (_event: Event) => {
      // The override fully owns the click — the header yields entirely
      // when this prop is set (see DropWizardHeader.handleSaveAndExit).
      // So we must handle both branches here: open the modal if there's
      // work in flight, OR navigate away ourselves if nothing is queued
      // and nothing is uploading.
      const queued = uploadState.files.filter((f) => f.status === "queued");
      const interceptNeeded = uploadState.uploadingCount > 0 || queued.length > 0;
      if (!interceptNeeded) {
        navigateAwayToDrops();
        return;
      }

      // Snapshot the queued IDs AT THIS MOMENT — the merchant's decision
      // applies to the files they could see when they opened the dialog.
      // Files that complete uploading during the wait are not in this set
      // and won't be deleted.
      pendingSnapshotRef.current = {
        assetIds: queued
          .map((f) => f.assetId)
          .filter((id): id is string => id !== null),
        pendingCount: queued.length,
      };
      setSaveExitWaiting(false);
      setSaveExitOpen(true);
    },
    [uploadState, navigateAwayToDrops],
  );

  const handleSaveExitWait = useCallback(() => {
    setSaveExitWaiting(true);
  }, []);

  const handleSaveExitDiscard = useCallback(() => {
    const snapshot = pendingSnapshotRef.current;
    // Kick off the delete fire-and-forget; the server is the source of
    // truth and the merchant is navigating away regardless. In-flight
    // uploads keep running in the background — UploadController.destroy()
    // is NOT called (#17 spec: aborting risks partial R2 objects).
    void callDiscardPending(snapshot.assetIds);

    // Queue the navigation for AFTER the modal closes (see
    // pendingNavigationRef comment above). Closing is synchronous in
    // React state but the WC's `afterhide` event is async — onAfterHide
    // drains this ref once the WC has finished.
    pendingNavigationRef.current = navigateAwayToDrops;
    setSaveExitOpen(false);
  }, [callDiscardPending, navigateAwayToDrops]);

  const handleSaveExitClose = useCallback(() => {
    setSaveExitOpen(false);
    setSaveExitWaiting(false);
  }, []);

  // Fired by <s-modal>'s `afterhide` event — the WC has completed its
  // close and App Bridge has had a chance to un-dim the admin chrome.
  // Now it is safe to navigate.
  const handleSaveExitAfterHide = useCallback(() => {
    const nav = pendingNavigationRef.current;
    pendingNavigationRef.current = null;
    setSaveExitWaiting(false);
    if (nav) nav();
  }, []);

  // While the modal is in "wait" mode, watch the upload state. Once nothing
  // is queued AND nothing is uploading, the merchant's wait is over: queue
  // the discard+nav for after the modal closes, and ask the modal to close.
  // Server-side filter scopes deletes to PENDING_UPLOAD so we won't wipe an
  // UPLOADED row by accident if a snapshot ID happened to finish during the
  // wait.
  useEffect(() => {
    if (!saveExitOpen || !saveExitWaiting) return;
    const stillBusy =
      uploadState.uploadingCount > 0 ||
      uploadState.files.some((f) => f.status === "queued");
    if (stillBusy) return;

    const snapshot = pendingSnapshotRef.current;
    pendingNavigationRef.current = () => {
      void callDiscardPending(snapshot.assetIds).then(navigateAwayToDrops);
    };
    setSaveExitOpen(false);
  }, [
    saveExitOpen,
    saveExitWaiting,
    uploadState,
    callDiscardPending,
    navigateAwayToDrops,
  ]);

  if (isMobile) {
    return <MobileBlocker />;
  }

  const { files, uploadingCount, doneCount, failedCount, blockedMessage } =
    uploadState;

  // Assets the safety classifier rejected on a prior visit (#54 AC #5). Their
  // reason was persisted by #15; we show it as human microcopy.
  const rejectedAssets = data.assets.filter(
    (a) => a.pipelineStatus === "REJECTED" && a.failureMessage,
  );

  // Photos uploaded on a prior visit, persisted server-side. Within a single
  // session these are disjoint from `files` (the loader runs before this
  // session's uploads), so the two sets never double-count.
  const serverUploaded = data.assets.filter(
    (a) => a.pipelineStatus === "UPLOADED",
  );
  const uploadedFromServer = serverUploaded.length;

  // The "process" endpoint acts on every UPLOADED asset on the drop — prior
  // and this-session alike — so the count, grid, and button all derive from
  // that same total to stay consistent.
  const totalUploaded = doneCount + uploadedFromServer;
  const hasContent = files.length > 0 || uploadedFromServer > 0;
  const readyCount = totalUploaded;
  const canProcess = uploadingCount === 0 && totalUploaded > 0 && !processing;

  return (
    <s-page heading={t("drops.wizard.steps.upload")}>
      <DropWizardHeader
        currentStep="upload"
        dropId={data.drop.id}
        dropState={data.drop.state as import("@prisma/client").DropState}
        onSaveAndExit={handleSaveAndExitClick}
      />

      <SaveAndExitModal
        open={saveExitOpen}
        waiting={saveExitWaiting}
        uploadingCount={uploadState.uploadingCount}
        pendingCount={pendingSnapshotRef.current.pendingCount}
        onWait={handleSaveExitWait}
        onDiscard={handleSaveExitDiscard}
        onClose={handleSaveExitClose}
        onAfterHide={handleSaveExitAfterHide}
      />

      <s-section>
        <s-stack direction="block" gap="large">
          {blockedMessage && (
            <s-banner tone="warning" heading={t("drops.upload.uploadsPaused")}>
              {blockedMessage}
            </s-banner>
          )}

          {rejectedAssets.length > 0 && (
            <s-banner tone="critical" heading={t("drops.upload.someRejected")}>
              <s-stack direction="block" gap="small">
                {rejectedAssets.map((a) => (
                  <s-text key={a.id}>
                    {a.originalFilename}: {a.failureMessage}
                  </s-text>
                ))}
              </s-stack>
            </s-banner>
          )}

          <s-drop-zone
            accept="image/jpeg,image/png"
            multiple
            label={
              hasContent
                ? t("drops.upload.dropMore")
                : `${t("drops.upload.dropHere")}. ${t("drops.upload.orClick")}. ${t("drops.upload.formats")}`
            }
            onChange={handleDropZone}
          />

          {hasContent && (
            <>
              <s-stack direction="inline" gap="large" alignItems="center">
                <s-text>
                  {totalUploaded} {t("drops.upload.photosUploaded")}
                </s-text>
                {uploadingCount > 0 && (
                  <s-text color="subdued">
                    {uploadingCount} {t("drops.upload.uploading")}
                  </s-text>
                )}
                {failedCount > 0 && (
                  <s-badge tone="critical">
                    {failedCount} {t("drops.upload.failed")}
                  </s-badge>
                )}
              </s-stack>
              <s-text color="subdued">
                {t("drops.upload.estimatedCost", {
                  count: readyCount,
                  balance: data.currentBalance,
                })}
              </s-text>
              <s-stack direction="inline" gap="base">
                {serverUploaded.map((a) => (
                  <s-box
                    key={a.id}
                    padding="small-200"
                    borderWidth="base"
                    borderRadius="base"
                  >
                    <s-stack direction="block" gap="small" alignItems="center">
                      <s-thumbnail
                        src={a.previewUrl ?? undefined}
                        alt={a.originalFilename}
                        size="base"
                      />
                      <s-badge tone="success">
                        {t("drops.upload.uploaded")}
                      </s-badge>
                    </s-stack>
                  </s-box>
                ))}
                {files.map((f) => (
                  <UploadThumb
                    key={f.id}
                    file={f}
                    onRetry={() => controller.retry(f.id)}
                  />
                ))}
              </s-stack>
              <s-stack alignItems="end">
                <s-button
                  variant="primary"
                  disabled={!canProcess}
                  loading={processing}
                  onClick={handleProcess}
                >
                  {t("drops.upload.processN", { count: readyCount })}
                </s-button>
              </s-stack>
            </>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
