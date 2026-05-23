// UploadThumb — per-photo thumbnail in the upload grid (issue #12).
//
// Renders a thumbnail from a local blob URL (URL.createObjectURL), with a
// status badge overlay: uploading progress, done check, or failed retry.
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
    <div
      style={{
        position: "relative",
        width: 64,
        height: 64,
        borderRadius: "var(--p-border-radius-1)",
        overflow: "hidden",
        border: "1px solid var(--p-color-border-subdued)",
        background: "var(--p-color-bg-subdued)",
      }}
    >
      <img
        src={objectUrl}
        alt={file.file.name}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
      <div
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "center",
          padding: "var(--p-space-05)",
          background: "rgba(0, 0, 0, 0.5)",
        }}
      >
        {statusBadge}
      </div>
    </div>
  );
}
