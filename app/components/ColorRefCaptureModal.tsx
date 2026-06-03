// ColorRefCaptureModal — JIT color-reference capture (issue #19, ADR 0002).
//
// Opens after scope confirm (mounted on the upload step, gated on a loader flag
// that any in-scope color lacks a ColorReference). Lists each missing
// (Product, Color) and offers three entry methods:
//   - paste a hex (validated #RGB / #RRGGBB) → MERCHANT_HEX
//   - eyedrop a pixel from a past bound photo on a <canvas> → MERCHANT_EYEDROPPER
//   - skip (per row) / Skip all (dismiss)
//
// Capture is OPTIONAL: skipping persists nothing and never blocks. Scope is
// already locked by the time this shows, so the modal is purely additive.
//
// Polaris Web Components only (ADR 0005). The one escape hatch is the raw
// <canvas> the eyedropper draws into — Polaris has no pixel-sampling
// primitive, same documented exception as ColorSwatch's inline style.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { ColorSwatch } from "./ColorSwatch";
import { isValidHex, normalizeHex } from "../lib/color-references/hex";
import type { MissingColorRef } from "./dropScopeList.helpers";

export const COLOR_REF_MODAL_ID = "color-ref-capture-modal";

// A past bound photo the eyedropper can sample. The URL is a short-lived signed
// GET for the processed cutout.
export interface PastPhoto {
  readonly assetId: string;
  readonly url: string;
}

export interface ColorRefCaptureModalProps {
  readonly dropId: string;
  readonly missing: readonly MissingColorRef[];
  readonly pastPhotos: readonly PastPhoto[];
  // Called after a successful save so the parent can drop the row from its
  // local missing list (and update the badge). Receives the captured tuple.
  readonly onCaptured?: (captured: {
    productShopifyId: string;
    colorLabel: string;
    hex: string;
  }) => void;
}

type SaveState = "idle" | "saving" | "error";

interface RowState {
  readonly hex: string;
  readonly saveState: SaveState;
  readonly captured: string | null; // the saved hex, drives the swatch + "Saved"
}

function rowKey(m: MissingColorRef): string {
  return `${m.productShopifyId} ${m.colorLabel}`;
}

// The inline error for a hex field: a save failure takes precedence (the most
// recent action), then a malformed non-empty entry (so the merchant sees why
// Save is disabled). An empty field shows nothing.
function hexFieldError(
  t: TFunction,
  rs: RowState | undefined,
): string | undefined {
  if (rs?.saveState === "error") {
    return t("drops.colorRefs.saveFailed");
  }
  const hex = rs?.hex ?? "";
  if (hex.length > 0 && !isValidHex(hex)) {
    return t("drops.colorRefs.hexInvalid");
  }
  return undefined;
}

export function ColorRefCaptureModal({
  dropId,
  missing,
  pastPhotos,
  onCaptured,
}: ColorRefCaptureModalProps) {
  const { t } = useTranslation();

  // Per-row capture state, keyed by (product, color). Rows the merchant skips
  // are removed from `rows` so they disappear from the list.
  const [rows, setRows] = useState<MissingColorRef[]>(() => [...missing]);
  const [state, setState] = useState<Record<string, RowState>>({});

  // Eyedropper sub-view: which row is sampling, plus the captured hex preview.
  const [eyedropFor, setEyedropFor] = useState<MissingColorRef | null>(null);

  const setRowState = useCallback((key: string, patch: Partial<RowState>) => {
    setState((prev) => ({
      ...prev,
      [key]: {
        hex: prev[key]?.hex ?? "",
        saveState: prev[key]?.saveState ?? "idle",
        captured: prev[key]?.captured ?? null,
        ...patch,
      },
    }));
  }, []);

  const persist = useCallback(
    async (
      m: MissingColorRef,
      hex: string,
      source: "MERCHANT_HEX" | "MERCHANT_EYEDROPPER",
    ) => {
      const key = rowKey(m);
      const normalized = normalizeHex(hex);
      if (normalized === null) {
        setRowState(key, { saveState: "error" });
        return;
      }
      setRowState(key, { saveState: "saving" });
      try {
        const res = await fetch(`/app/api/drops/${dropId}/color-references`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productShopifyId: m.productShopifyId,
            colorLabel: m.colorLabel,
            hex: normalized,
            source,
          }),
        });
        if (!res.ok) {
          setRowState(key, { saveState: "error" });
          return;
        }
        setRowState(key, { saveState: "idle", captured: normalized });
        onCaptured?.({
          productShopifyId: m.productShopifyId,
          colorLabel: m.colorLabel,
          hex: normalized,
        });
      } catch {
        setRowState(key, { saveState: "error" });
      }
    },
    [dropId, onCaptured, setRowState],
  );

  const skipRow = useCallback((m: MissingColorRef) => {
    setRows((prev) => prev.filter((r) => rowKey(r) !== rowKey(m)));
  }, []);

  if (rows.length === 0) {
    // Everything captured or skipped — render an empty modal body with a Done
    // button so the merchant can dismiss. (The parent controls visibility via
    // App Bridge; this guards against a flash of an empty list.)
    return (
      <s-modal id={COLOR_REF_MODAL_ID} heading={t("drops.colorRefs.title")}>
        <s-button slot="primary-action" command="--hide" commandFor={COLOR_REF_MODAL_ID}>
          {t("drops.colorRefs.done")}
        </s-button>
      </s-modal>
    );
  }

  return (
    <s-modal id={COLOR_REF_MODAL_ID} heading={t("drops.colorRefs.title")}>
      {eyedropFor ? (
        <EyedropView
          photos={pastPhotos}
          onCancel={() => setEyedropFor(null)}
          onPick={async (hex) => {
            const target = eyedropFor;
            setEyedropFor(null);
            await persist(target, hex, "MERCHANT_EYEDROPPER");
          }}
        />
      ) : (
        <s-stack direction="block" gap="base">
          <s-paragraph>
            {t("drops.colorRefs.intro", { count: rows.length })}
          </s-paragraph>
          {rows.map((m) => {
            const key = rowKey(m);
            const rs = state[key];
            const captured = rs?.captured ?? null;
            return (
              <s-box
                key={key}
                padding="base"
                borderWidth="base"
                borderRadius="base"
              >
                <s-stack direction="block" gap="small">
                  <s-stack direction="inline" gap="small" alignItems="center">
                    <ColorSwatch hex={captured} size={18} />
                    <s-text type="strong">{m.colorLabel}</s-text>
                    <s-text color="subdued">{m.productTitle}</s-text>
                  </s-stack>
                  {captured ? (
                    <s-badge tone="success">{t("drops.colorRefs.saved")}</s-badge>
                  ) : (
                    <s-stack direction="inline" gap="small" alignItems="end">
                      <s-text-field
                        label={t("drops.colorRefs.hexLabel")}
                        placeholder={t("drops.colorRefs.hexPlaceholder")}
                        value={rs?.hex ?? ""}
                        error={hexFieldError(t, rs)}
                        onInput={(e: Event) =>
                          setRowState(key, {
                            hex: (e.currentTarget as HTMLInputElement).value,
                            saveState: "idle",
                          })
                        }
                      />
                      <s-button
                        variant="primary"
                        disabled={!isValidHex(rs?.hex ?? "")}
                        loading={rs?.saveState === "saving"}
                        onClick={() => persist(m, rs?.hex ?? "", "MERCHANT_HEX")}
                      >
                        {t("drops.colorRefs.save")}
                      </s-button>
                      <s-button onClick={() => setEyedropFor(m)}>
                        {t("drops.colorRefs.eyedrop")}
                      </s-button>
                      <s-button variant="tertiary" onClick={() => skipRow(m)}>
                        {t("drops.colorRefs.skip")}
                      </s-button>
                    </s-stack>
                  )}
                </s-stack>
              </s-box>
            );
          })}
        </s-stack>
      )}

      {!eyedropFor && (
        <s-button
          slot="secondary-actions"
          command="--hide"
          commandFor={COLOR_REF_MODAL_ID}
        >
          {t("drops.colorRefs.skipAll")}
        </s-button>
      )}
    </s-modal>
  );
}

// The eyedropper sub-view: draws each past photo into a <canvas> and reads the
// clicked pixel's RGB. <canvas> is the documented Polaris escape hatch (no WC
// primitive exposes pixel data).
function EyedropView({
  photos,
  onCancel,
  onPick,
}: {
  readonly photos: readonly PastPhoto[];
  readonly onCancel: () => void;
  readonly onPick: (hex: string) => void;
}) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<string | null>(null);

  if (photos.length === 0) {
    return (
      <s-stack direction="block" gap="base">
        <s-paragraph>{t("drops.colorRefs.eyedropEmpty")}</s-paragraph>
        <s-button onClick={onCancel}>{t("drops.colorRefs.eyedropCancel")}</s-button>
      </s-stack>
    );
  }

  return (
    <s-stack direction="block" gap="base">
      <s-heading>{t("drops.colorRefs.eyedropTitle")}</s-heading>
      <s-paragraph>{t("drops.colorRefs.eyedropIntro")}</s-paragraph>
      <s-stack direction="inline" gap="base">
        {photos.map((p) => (
          <EyedropCanvas key={p.assetId} url={p.url} onSample={setPreview} />
        ))}
      </s-stack>
      <s-stack direction="inline" gap="small" alignItems="center">
        <ColorSwatch hex={preview} size={24} />
        <s-text>{preview ?? t("drops.colorRefs.capturedSwatch")}</s-text>
      </s-stack>
      <s-stack direction="inline" gap="small">
        <s-button
          variant="primary"
          disabled={preview === null}
          onClick={() => preview && onPick(preview)}
        >
          {t("drops.colorRefs.eyedropUse")}
        </s-button>
        <s-button variant="tertiary" onClick={onCancel}>
          {t("drops.colorRefs.eyedropCancel")}
        </s-button>
      </s-stack>
    </s-stack>
  );
}

function toHexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

// One sampleable photo. Loads the image into a canvas (crossOrigin so the
// signed R2 URL's pixels are readable, not tainted) and reports the clicked
// pixel's hex up to the parent.
function EyedropCanvas({
  url,
  onSample,
}: {
  readonly url: string;
  readonly onSample: (hex: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      // Cap the drawn size so a large cutout doesn't blow the modal layout;
      // pixel sampling is scale-tolerant for picking a flat color.
      const maxEdge = 160;
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
    };
    img.src = url;
  }, [url]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.floor(((e.clientX - rect.left) / rect.width) * canvas.width);
      const y = Math.floor(((e.clientY - rect.top) / rect.height) * canvas.height);
      try {
        const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
        onSample(`#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`);
      } catch {
        // A tainted canvas (CORS) throws on getImageData — nothing to sample.
      }
    },
    [onSample],
  );

  return (
    <canvas
      ref={canvasRef}
      onClick={handleClick}
      style={{ cursor: "crosshair", borderRadius: "6px", border: "1px solid rgba(0,0,0,0.15)" }}
    />
  );
}
