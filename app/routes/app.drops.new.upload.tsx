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
import { useState, useCallback, useEffect } from "react";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { computeBalance } from "../lib/credit-ledger";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import { DropWizardHeader } from "../components/DropWizardHeader";
import { MobileBlocker } from "../components/MobileBlocker";
import { UploadController, type UploadState } from "../components/UploadController";
import { UploadThumb } from "../components/UploadThumb";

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

  return {
    drop: { id: drop.id, state: drop.state },
    assets: assets.map((a) => ({
      id: a.id,
      pipelineStatus: a.pipelineStatus,
      originalFilename: a.originalFilename,
      mimeType: a.mimeType,
    })),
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

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      if (e.dataTransfer.files) {
        handleFiles(e.dataTransfer.files);
      }
    },
    [handleFiles],
  );

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const input = e.target;
      if (input.files) {
        handleFiles(input.files);
      }
      input.value = "";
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

  if (isMobile) {
    return <MobileBlocker />;
  }

  const { files, uploadingCount, doneCount, failedCount } = uploadState;
  const hasFiles = files.length > 0;
  const readyCount = doneCount;
  const canProcess = uploadingCount === 0 && doneCount > 0 && !processing;

  const uploadedFromServer = data.assets.filter(
    (a) => a.pipelineStatus === "UPLOADED",
  ).length;

  return (
    <s-page heading={t("drops.wizard.steps.upload")}>
      <DropWizardHeader
        currentStep="upload"
        dropId={data.drop.id}
        dropState={data.drop.state as import("@prisma/client").DropState}
      />

      <div
        style={{
          border: "2px dashed var(--p-color-border-subdued)",
          borderRadius: "var(--p-border-radius-2)",
          padding: hasFiles ? "var(--p-space-4)" : "var(--p-space-12)",
          textAlign: "center",
        }}
        onDrop={handleDrop}
        onDragOver={(e) => e.preventDefault()}
      >
        <input
          type="file"
          accept="image/jpeg,image/png"
          multiple
          style={{ display: "none" }}
          id="upload-file-input"
          onChange={handleFileInput}
        />
        <label
          htmlFor="upload-file-input"
          style={{ cursor: "pointer", display: "block" }}
        >
          {hasFiles
            ? t("drops.upload.dropMore")
            : (
              <>
                <s-text color="subdued">
                  {t("drops.upload.dropHere")}
                </s-text>
                <br />
                <s-text color="subdued">
                  {t("drops.upload.orClick")}
                </s-text>
                <br />
                <s-text color="subdued">
                  {t("drops.upload.formats")}
                </s-text>
              </>
            )}
        </label>
      </div>

      {hasFiles && (
        <>
          <s-stack direction="inline" gap="large">
            <s-text>{doneCount + uploadedFromServer} {t("drops.upload.photosUploaded")}</s-text>
            {uploadingCount > 0 && (
              <s-text color="subdued">{uploadingCount} {t("drops.upload.uploading")}</s-text>
            )}
            {failedCount > 0 && (
              <s-badge tone="critical">{failedCount} {t("drops.upload.failed")}</s-badge>
            )}
          </s-stack>

          <s-text color="subdued">
            {t("drops.upload.estimatedCost", {
              count: readyCount,
              balance: data.currentBalance,
            })}
          </s-text>

          <s-stack direction="inline" gap="small">
            {files.map((f) => (
              <UploadThumb
                key={f.id}
                file={f}
                onRetry={() => controller.retry(f.id)}
              />
            ))}
          </s-stack>

          <s-button
            variant="primary"
            disabled={!canProcess}
            loading={processing}
            onClick={handleProcess}
          >
            {t("drops.upload.processN", { count: readyCount })}
          </s-button>
        </>
      )}
    </s-page>
  );
}
