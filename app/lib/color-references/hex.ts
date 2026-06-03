// Hex-color validation + normalization (issue #19).
//
// Shared by the JIT capture modal (client-side field validation), the persist
// API route (server-side guard), and any future Settings color surface. Accepts
// #RGB and #RRGGBB (case-insensitive); rejects everything else ("green", "#12",
// "#12345", missing leading #). Normalizes to lowercase #rrggbb so the stored
// value is canonical regardless of how the merchant typed or eyedropped it.

const SHORT_HEX = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const LONG_HEX = /^#[0-9a-f]{6}$/i;

export function isValidHex(value: string): boolean {
  return SHORT_HEX.test(value) || LONG_HEX.test(value);
}

// Returns the canonical lowercase #rrggbb, or null if the input isn't a valid
// hex. Expands #RGB → #rrggbb.
export function normalizeHex(value: string): string | null {
  const short = SHORT_HEX.exec(value);
  if (short) {
    const [, r, g, b] = short;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (LONG_HEX.test(value)) {
    return value.toLowerCase();
  }
  return null;
}
