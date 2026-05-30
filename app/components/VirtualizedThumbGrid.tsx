// VirtualizedThumbGrid — the processing-screen thumbnail grid (issue #16).
//
// Hand-rolled windowing (no virtualization dependency added). For large
// batches, only the cells in (or near) the viewport are mounted; spacer
// boxes preserve scroll height so the scrollbar behaves and DOM node count
// stays bounded for 200+ photo Drops.
//
// Layout adapts to batch size: when the natural grid height already fits
// inside the viewport (small batches), the scroll container is dropped and
// the grid renders at natural height — otherwise the card sits with ~80%
// empty space wrapping three thumbnails. Above the threshold the original
// windowed scroller takes over.
//
// Per-cell status marker: a Polaris s-badge in the corner with a tone-
// mapped icon. Bridges the previous design's contrast problem (a bare
// glyph character disappeared against bright photo backgrounds). Tones
// carry semantic color from the Polaris palette so the marker remains
// legible regardless of photo content.
//
// Live updates come from the page-level SSE store (already 250ms-batched
// by useEventSource), passed in as `liveAssets`; this component does not
// subscribe itself — it re-renders when the batched map identity changes.

import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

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

// Polaris s-badge tone values — typed narrowly so the JSX prop matches.
type BadgeTone =
  | "info"
  | "success"
  | "warning"
  | "critical"
  | "auto"
  | "neutral"
  | "caution";

// Marker icons — narrow union to satisfy s-badge's IconType prop, which
// rejects bare `string`. Each value is a name from the Polaris icon
// registry; the full set is validated via validate_component_codeblocks.
type MarkerIcon =
  | "clock"
  | "wand"
  | "search"
  | "upload"
  | "check-circle"
  | "alert-triangle";

// Marker keys — one per visually-distinct status group. Used both for the
// (tone, icon) lookup AND as the tooltip-id suffix so each cell can point
// its s-text interestFor at the right s-tooltip. Six tooltip nodes total
// in the DOM (one per key), regardless of asset count — this is why the
// keys are shared across multiple AssetPipelineStatus values.
type MarkerKey =
  | "queued"
  | "bgRemoval"
  | "matching"
  | "uploading"
  | "done"
  | "error";

const MARKER_KEYS: readonly MarkerKey[] = [
  "queued",
  "bgRemoval",
  "matching",
  "uploading",
  "done",
  "error",
];

// Stable id used as the s-tooltip id and as the s-text interestFor target.
// Namespaced so this grid's tooltips don't collide with any other tooltip
// component on the page.
function tooltipId(key: MarkerKey): string {
  return `thumb-status-${key}`;
}

// Status → (tone, icon, key) marker map. The key drives both tooltip
// linkage and the i18n label.
function markerFor(
  status: AssetPipelineStatus,
): { tone: BadgeTone; icon: MarkerIcon; key: MarkerKey } {
  switch (status) {
    case "PENDING_UPLOAD":
    case "UPLOADED":
      return { tone: "neutral", icon: "clock", key: "queued" };
    case "BG_REMOVING":
    case "BG_REMOVED":
      return { tone: "info", icon: "wand", key: "bgRemoval" };
    case "CLASSIFYING":
    case "CLASSIFIED":
      return { tone: "info", icon: "search", key: "matching" };
    case "BINDING_TO_SHOPIFY":
      return { tone: "info", icon: "upload", key: "uploading" };
    case "BOUND":
      return { tone: "success", icon: "check-circle", key: "done" };
    case "FAILED":
    case "REJECTED":
      return { tone: "critical", icon: "alert-triangle", key: "error" };
  }
}

export function VirtualizedThumbGrid({
  assets,
  liveAssets,
  cellSize = DEFAULT_CELL,
  viewportHeight = DEFAULT_VIEWPORT,
  columns = DEFAULT_COLUMNS,
}: VirtualizedThumbGridProps) {
  const { t } = useTranslation();
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const rowHeight = cellSize + CELL_GAP;
  const totalRows = Math.ceil(assets.length / columns);
  const totalHeight = totalRows * rowHeight;

  // Adapt to batch size: virtualize+scroll when content exceeds the
  // viewport cap; render at natural height otherwise. The threshold is
  // the viewportHeight itself — no magic number — so it self-adjusts if
  // columns or cellSize change.
  const useScrollWindow = totalHeight > viewportHeight;

  const onScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  // Shared cell renderer — same chrome whether we're in windowed or
  // natural-height mode. Each badge is wrapped in <s-text interestFor>
  // pointing at the per-status s-tooltip rendered once below; this keeps
  // tooltip DOM nodes at 6 regardless of asset count. (s-badge itself
  // doesn't accept interestFor; s-text wrapping is the validated path.)
  const renderCell = (asset: ThumbGridAsset) => {
    const live = liveAssets.get(asset.id);
    const status = live?.pipelineStatus ?? asset.pipelineStatus;
    // Prefer a live processed URL, then a load-time processed URL, then
    // the raw URL — the raw→processed swap happens the moment a live
    // BG_REMOVED event supplies processedUrl.
    const src =
      live?.processedUrl ?? asset.processedUrl ?? asset.rawUrl ?? undefined;
    const marker = markerFor(status);
    return (
      <div
        key={asset.id}
        style={{
          position: "relative",
          inlineSize: `${cellSize}px`,
          blockSize: `${cellSize}px`,
        }}
      >
        <s-thumbnail src={src} alt={status} size="base" />
        <div
          style={{
            position: "absolute",
            insetBlockStart: "2px",
            insetInlineEnd: "2px",
          }}
        >
          <s-text interestFor={tooltipId(marker.key)}>
            <s-badge tone={marker.tone} icon={marker.icon} />
          </s-text>
        </div>
      </div>
    );
  };

  // Six shared tooltips, one per marker key. Rendered once at the root of
  // the grid container so every cell with that key resolves its
  // interestFor lookup to the same node — cheap regardless of how many
  // assets the grid holds.
  const tooltipNodes = MARKER_KEYS.map((key) => (
    <s-tooltip key={key} id={tooltipId(key)}>
      {t(`drops.processing.statusTooltip.${key}`)}
    </s-tooltip>
  ));

  const gridStyle: React.CSSProperties = {
    display: "grid",
    gridTemplateColumns: `repeat(${columns}, ${cellSize}px)`,
    gap: `${CELL_GAP}px`,
  };

  // Natural-height mode: render every cell, no scroll container, no
  // spacers. The card around us shrinks to fit the grid + padding.
  if (!useScrollWindow) {
    return (
      <div data-testid="virtualized-thumb-grid">
        {tooltipNodes}
        <div style={gridStyle}>{assets.map(renderCell)}</div>
      </div>
    );
  }

  // Windowed mode: only mount cells in (or near) the viewport; spacers
  // preserve scroll height so the scrollbar behaves and DOM node count
  // stays bounded for 200+ photo Drops.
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

  const visible = assets.slice(startIndex, endIndex);

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      style={{ height: `${viewportHeight}px`, overflowY: "auto" }}
      data-testid="virtualized-thumb-grid"
    >
      {tooltipNodes}
      <div style={{ height: `${topSpacer}px` }} aria-hidden="true" />
      <div style={gridStyle}>{visible.map(renderCell)}</div>
      <div style={{ height: `${bottomSpacer}px` }} aria-hidden="true" />
    </div>
  );
}
