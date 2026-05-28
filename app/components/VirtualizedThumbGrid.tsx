// VirtualizedThumbGrid — the processing-screen thumbnail grid (issue #16).
//
// Hand-rolled windowing (no virtualization dependency added). Only the cells in
// (or near) the viewport are mounted; spacer boxes above and below preserve the
// full scroll height so the scrollbar behaves and the DOM node count stays
// bounded even for a 200+ photo Drop. Trade-off: a tiny amount of scroll math
// vs. pulling in react-virtuoso. Fixed cell size makes the math exact and cheap.
//
// Each cell renders the asset thumbnail (raw R2 URL initially, swapped to the
// processed R2 URL the moment a BG_REMOVED event supplies `processedUrl`) and a
// per-stage status glyph (✓ done / ⚡ classifying / ☁ uploading / ⚠ failed),
// matching the wireframe legend.
//
// Live updates come from the page-level SSE store (already 250ms-batched by
// useEventSource), passed in as `liveAssets`; this component does not subscribe
// itself — it re-renders when the batched map identity changes.

import { useCallback, useRef, useState } from "react";

import type { AssetPipelineStatus } from "@prisma/client";
import type { AssetLiveState } from "../hooks/useEventSource";

export interface ThumbGridAsset {
  readonly id: string;
  readonly pipelineStatus: AssetPipelineStatus;
  /** Raw R2 signed URL minted by the loader (initial thumbnail source). */
  readonly rawUrl: string | null;
  /** Processed R2 signed URL if already available at load time. */
  readonly processedUrl: string | null;
}

export interface VirtualizedThumbGridProps {
  readonly assets: readonly ThumbGridAsset[];
  readonly liveAssets: ReadonlyMap<string, AssetLiveState>;
  readonly cellSize?: number;
  /** Visible viewport height in px (the scroll container). */
  readonly viewportHeight?: number;
  /** Columns; the grid wraps cells into this many per row. */
  readonly columns?: number;
}

const DEFAULT_CELL = 64;
const CELL_GAP = 8;
const DEFAULT_VIEWPORT = 320;
const DEFAULT_COLUMNS = 10;
const OVERSCAN_ROWS = 2;

function glyphFor(status: AssetPipelineStatus): string {
  switch (status) {
    case "BOUND":
      return "✓";
    case "CLASSIFYING":
    case "CLASSIFIED":
      return "⚡";
    case "BINDING_TO_SHOPIFY":
      return "☁";
    case "FAILED":
    case "REJECTED":
      return "⚠";
    default:
      return "…";
  }
}

export function VirtualizedThumbGrid({
  assets,
  liveAssets,
  cellSize = DEFAULT_CELL,
  viewportHeight = DEFAULT_VIEWPORT,
  columns = DEFAULT_COLUMNS,
}: VirtualizedThumbGridProps) {
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const rowHeight = cellSize + CELL_GAP;
  const totalRows = Math.ceil(assets.length / columns);
  const totalHeight = totalRows * rowHeight;

  const firstVisibleRow = Math.max(
    0,
    Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS,
  );
  const visibleRowCount =
    Math.ceil(viewportHeight / rowHeight) + OVERSCAN_ROWS * 2;
  const lastVisibleRow = Math.min(totalRows, firstVisibleRow + visibleRowCount);

  const startIndex = firstVisibleRow * columns;
  const endIndex = Math.min(assets.length, lastVisibleRow * columns);
  const topSpacer = firstVisibleRow * rowHeight;
  const bottomSpacer = Math.max(0, totalHeight - lastVisibleRow * rowHeight);

  const onScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const visible = assets.slice(startIndex, endIndex);

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      style={{ height: `${viewportHeight}px`, overflowY: "auto" }}
      data-testid="virtualized-thumb-grid"
    >
      <div style={{ height: `${topSpacer}px` }} aria-hidden="true" />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${columns}, ${cellSize}px)`,
          gap: `${CELL_GAP}px`,
        }}
      >
        {visible.map((asset) => {
          const live = liveAssets.get(asset.id);
          const status = live?.pipelineStatus ?? asset.pipelineStatus;
          // Prefer a live processed URL, then a load-time processed URL, then
          // the raw URL — the raw→processed swap happens the moment a live
          // BG_REMOVED event supplies processedUrl.
          const src =
            live?.processedUrl ?? asset.processedUrl ?? asset.rawUrl ?? undefined;
          const isError = status === "FAILED" || status === "REJECTED";
          return (
            <div
              key={asset.id}
              style={{ position: "relative", inlineSize: `${cellSize}px`, blockSize: `${cellSize}px` }}
            >
              <s-thumbnail src={src} alt={status} size="base" />
              <div
                style={{
                  position: "absolute",
                  insetBlockStart: "2px",
                  insetInlineEnd: "2px",
                  fontSize: "12px",
                  lineHeight: 1,
                }}
                aria-hidden="true"
              >
                <s-text tone={isError ? "critical" : "neutral"}>{glyphFor(status)}</s-text>
              </div>
            </div>
          );
        })}
      </div>
      <div style={{ height: `${bottomSpacer}px` }} aria-hidden="true" />
    </div>
  );
}
