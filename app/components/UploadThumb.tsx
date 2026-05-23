// UploadThumb — per-photo thumbnail in the upload grid (issue #12).
//
// Renders a thumbnail from a local blob URL via <s-thumbnail>, with a
// status badge stacked beneath: uploading progress, done check, or
// failed retry. Zero custom CSS — 100% Polaris Web Components.
//
// The component revokes the blob URL on unmount for memory hygiene.

import { useEffect, useMemo } from "react";
import type { UploadFileState } from "./UploadController";

export interface UploadThumbProps {
  file: UploadFileState;
  onRetry: () => void;
}

export function UploadThumb({ file, onRetry }: UploadThumbProps) {
  const objectUrl = useMemo(() => URL.createObjectURL(file.file), [file.file]);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [objectUrl]);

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
    <s-stack direction="block" gap="small">
      <s-thumbnail
        src={objectUrl}
        alt={file.file.name}
        size="small"
      />
      {statusBadge}
    </s-stack>
  );
}
