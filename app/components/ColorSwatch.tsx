// ColorSwatch — a tiny visual representation of a color reference (ADR 0002).
//
// Two modes:
//   - filled (hex !== null): a colored square that surfaces the brand-truth
//     for a "color label → pixel value" mapping. The hex code is the tooltip
//     so a merchant can confirm the exact swatch.
//   - missing (hex === null): a hollow placeholder so the "no reference yet"
//     case stays visually present in the layout (parity with the ▢ indicator
//     used in the Color dropdown options). Title carries an explanatory
//     i18n string.
//
// Implementation: a plain React component rendering a span with inline
// background — no customElements.define precedent in this app, and a true
// custom element would just wrap the same one-line visual. Inline `style` is
// the only Polaris escape hatch we need here; `<s-box background>` accepts
// only token names ('transparent' | 'subdued' | 'base' | 'strong'), not the
// arbitrary hex values that are the entire point of this component.

import type { CSSProperties } from "react";

export interface ColorSwatchProps {
  /** The hex (e.g. "#9CAF88") for a known reference, or null for "missing". */
  readonly hex: string | null | undefined;
  /** Hover-tooltip text. Defaults to the hex code (or a "missing" string). */
  readonly title?: string;
  /** Square edge length in CSS pixels. Defaults to 16. */
  readonly size?: number;
}

export function ColorSwatch({ hex, title, size = 16 }: ColorSwatchProps) {
  const present = typeof hex === "string" && hex.length > 0;
  const style: CSSProperties = {
    display: "inline-block",
    inlineSize: `${size}px`,
    blockSize: `${size}px`,
    borderRadius: "3px",
    border: "1px solid var(--s-color-border, rgba(0,0,0,0.15))",
    verticalAlign: "middle",
    ...(present
      ? { backgroundColor: hex }
      : {
          background:
            "repeating-linear-gradient(45deg, transparent, transparent 3px, rgba(0,0,0,0.15) 3px, rgba(0,0,0,0.15) 4px)",
        }),
  };
  return (
    <span
      aria-hidden="true"
      title={title ?? (present ? hex : undefined)}
      style={style}
    />
  );
}
