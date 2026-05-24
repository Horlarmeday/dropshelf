// UploadThumb — per-photo thumbnail in the upload grid (issue #12).
//
// Renders a local preview via <s-thumbnail>, with a status badge stacked
// beneath: uploading progress, done check, or failed retry. 100% Polaris
// Web Components.
//
// The preview source is a data: URL (FileReader.readAsDataURL), not a
// blob: object URL. Inside the Shopify Admin embedded iframe, s-thumbnail
// cannot resolve blob: URLs (net::ERR_FILE_NOT_FOUND) — the blob registry
// isn't reachable from the component's render context — so it falls back to
// its broken-image placeholder. A data: URL carries the bytes inline and
// renders regardless of context. No object URL is created, so none needs
// revoking; the data string is dropped when the component unmounts.

import { useEffect, useState } from "react";
import type { UploadFileState } from "./UploadController";

export interface UploadThumbProps {
  file: UploadFileState;
  onRetry: () => void;
}

export function UploadThumb({ file, onRetry }: UploadThumbProps) {
  const [dataUrl, setDataUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    const reader = new FileReader();
    reader.onload = () => {
      if (!cancelled && typeof reader.result === "string") {
        setDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file.file);
    return () => {
      cancelled = true;
      reader.abort();
    };
  }, [file.file]);

  const statusBadge = (() => {
    switch (file.status) {
      case "uploading":
        return (
          <s-badge tone="info">
            {file.progress}%
          </s-badge>
        );
      case "done":
        return (
          <s-badge tone="success">Done</s-badge>
        );
      case "failed":
        return (
          <s-button
            variant="tertiary"
            tone="critical"
            onClick={onRetry}
          >
            Retry
          </s-button>
        );
      default:
        return (
          <s-badge tone="neutral">Queued</s-badge>
        );
    }
  })();

  return (
    <s-box padding="small-200" borderWidth="base" borderRadius="base">
      <s-stack direction="block" gap="small" alignItems="center">
        <s-thumbnail src={dataUrl} alt={file.file.name} size="base" />
        {statusBadge}
      </s-stack>
    </s-box>
  );
}
