// ProgressBar — a minimal progress bar for the Processing screen (issue #16).
//
// Polaris Web Components (installed @shopify/polaris-types@1.0.7) ship no
// progress-bar element. Per ADR 0005, when a component doesn't exist in Polaris
// WC we build our own host-element component rather than reach for Polaris
// React — this is plain React rendering a styled <div>, NOT @shopify/polaris.
//
// Visual: a rounded track with a filled portion. Uses Polaris CSS custom
// properties for color/spacing so it stays on-theme inside the Admin.

export interface ProgressBarProps {
  readonly value: number;
  readonly max: number;
  /** Track height. "large" for the overall bar, "small" for stage rows. */
  readonly size?: "small" | "large";
  readonly accessibilityLabel?: string;
}

export function ProgressBar({
  value,
  max,
  size = "large",
  accessibilityLabel,
}: ProgressBarProps) {
  const safeMax = Math.max(max, 1);
  const pct = Math.min(100, Math.max(0, (value / safeMax) * 100));
  const height = size === "large" ? 12 : 6;

  return (
    <div
      role="progressbar"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={safeMax}
      aria-label={accessibilityLabel}
      style={{
        inlineSize: "100%",
        blockSize: `${height}px`,
        backgroundColor: "var(--s-color-bg-fill-tertiary, #e3e3e3)",
        borderRadius: "var(--s-border-radius-full, 9999px)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          inlineSize: `${pct}%`,
          blockSize: "100%",
          backgroundColor: "var(--s-color-bg-fill-brand, #303030)",
          borderRadius: "inherit",
          transition: "inline-size 200ms ease",
        }}
      />
    </div>
  );
}
