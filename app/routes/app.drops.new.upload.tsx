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
import { useAppBridge } from "@shopify/app-bridge-react";

import { DropWizardHeader } from "../components/DropWizardHeader";
import { MobileBlocker } from "../components/MobileBlocker";
import { UploadController, type UploadState } from "../components/UploadController";
import { UploadThumb } from "../components/UploadThumb";
import {
  SaveAndExitModal,
  SAVE_AND_EXIT_MODAL_ID,
} from "../components/SaveAndExitModal";
import {
  ColorRefCaptureModal,
  COLOR_REF_MODAL_ID,
  type PastPhoto,
} from "../components/ColorRefCaptureModal";
import {
  listMissingColorRefs,
  type MissingColorRef,
  type VariantSnapshotRow,
} from "../components/dropScopeList.helpers";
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

  // JIT color-reference capture (#19, ADR 0002). Compute which in-scope colors
  // still lack a ColorReference from the locked variant snapshot minus the
  // existing references. Mounted here (not on the scope step) so it shows AFTER
  // scope is locked — non-blocking, no redirect-unmount race.
  // Prisma types variantSnapshot as JsonValue; narrow to unknown before the
  // structural cast (avoids `as unknown as X` while staying type-safe — the
  // Array.isArray guard makes the cast sound).
  const rawSnapshot: unknown = drop.variantSnapshot;
  const snapshot: VariantSnapshotRow[] = Array.isArray(rawSnapshot)
    ? (rawSnapshot as VariantSnapshotRow[])
    : [];
  const existingRefs =
    drop.scopedProductIds.length === 0
      ? []
      : await db.colorReference.findMany({
          where: {
            shopId: shop.id,
            productShopifyId: { in: drop.scopedProductIds },
          },
          select: { productShopifyId: true, colorLabel: true },
        });
  const missingColorRefs: MissingColorRef[] = listMissingColorRefs(
    snapshot,
    existingRefs,
  );

  // Recent bound photos for the eyedropper picker — their processed cutouts,
  // signed for the browser canvas. Cross-Drop (the merchant may eyedrop a color
  // from any past shoot), capped to a handful so the modal stays light.
  const pastPhotos: PastPhoto[] =
    missingColorRefs.length === 0
      ? []
      : await (async () => {
          const bound = await db.asset.findMany({
            where: {
              drop: { shopId: shop.id },
              pipelineStatus: "BOUND",
              r2KeyProcessed: { not: null },
            },
            orderBy: { updatedAt: "desc" },
            take: 6,
            select: { id: true, r2KeyProcessed: true },
          });
          return Promise.all(
            bound.map(async (a) => ({
              assetId: a.id,
              url: await signGet(a.r2KeyProcessed as string, { ttlSeconds: 600 }),
            })),
          );
        })();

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
    missingColorRefs,
    pastPhotos,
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
    missingColorRefs: MissingColorRef[];
    pastPhotos: PastPhoto[];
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

  // ── Save-and-exit modal wiring (issue #17) ─────────────────────────────
  //
  // The <s-modal> is always mounted. Visibility is controlled via the App
  // Bridge JS API (`shopify.modal.show(id)` / `shopify.modal.hide(id)`) per
  // Shopify's canonical pattern. We do NOT call showOverlay/hideOverlay on
  // a ref — that left the WC half-bootstrapped in earlier attempts and the
  // dismiss icon and events stopped working.
  //
  // saveExitWaiting drives the modal's two button configurations:
  //   * false — the decision view: destructive primary "Exit and discard
  //     pending" + secondary "Wait for uploads to finish".
  //   * true — the waiting view: just a "Cancel" escape hatch. The Wait
  //     useEffect below auto-closes the modal once uploads drain.
  //
  // pendingSnapshotRef captures queued asset IDs AT MODAL OPEN (the spec's
  // snapshot-at-open gotcha): a file that flips queued→uploading mid-wait
  // is NOT in the snapshot and so does not get deleted.
  //
  // pendingNavigationRef is the close-then-navigate seam. The discard
  // button kicks off its fetch immediately but stashes the post-close
  // navigation here; onAfterHide drains the ref after the WC fully closes
  // (which also lets App Bridge un-dim the admin chrome).
  const shopify = useAppBridge();

  // JIT color-reference capture (#19). The modal auto-opens once on mount when
  // scope is locked with in-scope colors that lack a reference — optional and
  // non-blocking: closing/skipping leaves scope locked and the merchant
  // uploading. The modal manages its own per-row capture/skip state internally.
  const colorRefAutoOpened = useRef(false);
  useEffect(() => {
    if (colorRefAutoOpened.current) return;
    if (data.missingColorRefs.length === 0) return;
    colorRefAutoOpened.current = true;
    shopify.modal.show(COLOR_REF_MODAL_ID);
  }, [data.missingColorRefs.length, shopify]);

  const [saveExitWaiting, setSaveExitWaiting] = useState(false);
  const pendingSnapshotRef = useRef<{
    assetIds: string[];
    pendingCount: number;
  }>({ assetIds: [], pendingCount: 0 });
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
        // this safe to retry; the merchant is navigating away regardless.
      }
    },
    [data.drop.id],
  );

  const handleSaveAndExitClick = useCallback(
    (_event: Event) => {
      // Open the modal only when there is something to confirm. Otherwise
      // fall through to a plain navigate (no interruption — the header
      // yields the click to us entirely).
      const queued = uploadState.files.filter((f) => f.status === "queued");
      const interceptNeeded =
        uploadState.uploadingCount > 0 || queued.length > 0;
      if (!interceptNeeded) {
        navigateAwayToDrops();
        return;
      }

      // Pin the queued IDs at this moment — see the snapshot-at-open gotcha
      // above.
      pendingSnapshotRef.current = {
        assetIds: queued
          .map((f) => f.assetId)
          .filter((id): id is string => id !== null),
        pendingCount: queued.length,
      };
      setSaveExitWaiting(false);
      shopify.modal.show(SAVE_AND_EXIT_MODAL_ID);
    },
    [uploadState, navigateAwayToDrops, shopify],
  );

  const handleSaveExitWait = useCallback(() => {
    // Switch to the waiting view. The modal stays open. The useEffect below
    // is the one that auto-closes the modal once uploads drain.
    setSaveExitWaiting(true);
  }, []);

  const handleSaveExitDiscard = useCallback(() => {
    const snapshot = pendingSnapshotRef.current;
    // Fire the delete; do NOT await — the merchant is navigating away
    // regardless. In-flight uploads keep running (UploadController.destroy
    // is NOT called; the spec forbids aborting because it risks partial
    // R2 objects).
    void callDiscardPending(snapshot.assetIds);
    // Stash the nav for after the modal closes. The button itself has
    // `command="--hide"` so the WC closes itself; we just drain on
    // afterhide. The reason we defer: App Bridge dims the admin chrome
    // outside our iframe while a modal is open, and only un-dims on the
    // WC's `afterhide` event. Navigating synchronously would leave the
    // destination page rendered under a stuck overlay.
    pendingNavigationRef.current = navigateAwayToDrops;
  }, [callDiscardPending, navigateAwayToDrops]);

  const handleSaveExitCancelWait = useCallback(() => {
    // The waiting-view cancel button. WC's `command="--hide"` closes the
    // modal; we just reset the waiting flag for the next open.
    setSaveExitWaiting(false);
  }, []);

  // Fires on EVERY close path (button command, dismiss icon, Escape,
  // backdrop). Reset the waiting flag so a re-open starts in the decision
  // view. Note we do NOT drain pendingNavigationRef here — only afterhide
  // does, because App Bridge hasn't finished un-dimming yet at `hide`.
  const handleSaveExitHide = useCallback(() => {
    setSaveExitWaiting(false);
  }, []);

  const handleSaveExitAfterHide = useCallback(() => {
    const nav = pendingNavigationRef.current;
    pendingNavigationRef.current = null;
    if (nav) nav();
  }, []);

  // While the modal is in waiting view, watch the upload state. Once
  // nothing is queued AND nothing is uploading, the merchant's wait is
  // done — close the modal and that's it. We deliberately do NOT
  // navigate away: "Wait for uploads to finish" is the merchant saying
  // they want to STAY and let uploads complete. Auto-navigating to
  // /app/drops would be the opposite of what the button promised. We
  // also do not call discard-pending: every snapshotted asset has long
  // since left PENDING_UPLOAD (otherwise we wouldn't be here), so a
  // delete call would be a no-op anyway, and "I want the uploads"
  // means leave them alone.
  useEffect(() => {
    if (!saveExitWaiting) return;
    const stillBusy =
      uploadState.uploadingCount > 0 ||
      uploadState.files.some((f) => f.status === "queued");
    if (stillBusy) return;

    shopify.modal.hide(SAVE_AND_EXIT_MODAL_ID);
  }, [saveExitWaiting, uploadState, shopify]);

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
        waiting={saveExitWaiting}
        uploadingCount={uploadState.uploadingCount}
        pendingCount={pendingSnapshotRef.current.pendingCount}
        onWait={handleSaveExitWait}
        onDiscard={handleSaveExitDiscard}
        onCancelWait={handleSaveExitCancelWait}
        onHide={handleSaveExitHide}
        onAfterHide={handleSaveExitAfterHide}
      />

      {data.missingColorRefs.length > 0 && (
        <ColorRefCaptureModal
          dropId={data.drop.id}
          missing={data.missingColorRefs}
          pastPhotos={data.pastPhotos}
        />
      )}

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
