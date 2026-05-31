// ReviewCard — one row of the Review Queue (issue #18).
//
// Renders the photo + three editable chips (Product / Color / Role) + the
// reference swatch beside Color, with Accept / Reject at the bottom. Owns
// per-card optimistic UI: clicking either button immediately removes the
// card from the parent's list (the parent owns the list state and uses a
// CSS fade-out on removal); the mutation runs in the background; a non-2xx
// response surfaces an inline <s-banner tone="critical"> with a Retry button
// that re-fires the mutation. The card is the source of truth for the
// merchant's pending edits — the parent reads back the chosen values only
// when it dispatches the mutation.
//
// Color is variant-encoded (no Binding.finalColor column — see PR notes).
// A Color chip change maps to the variant whose (productId, color) matches
// the chosen pair; the endpoint sees a new variantShopifyId and CORRECTED
// falls out of the variant diff.
//
// ▣ / ▢ decoration in the Color dropdown: raw Unicode in <s-option> labels
// works because Polaris renders the option's text-content as plain text.
// (Verified by spike: see the loader's colorReferenceIndex which drives the
// per-option decoration; no special escaping needed.)
//
// Polaris Web Components only (ADR 0005).

import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type {
  BindingRole,
  BindingReviewReason,
  BindingReviewState,
} from "@prisma/client";

import { ColorSwatch } from "./ColorSwatch";

// Subset of VariantSnapshotRow the card consumes. Loaded once at the route
// level and threaded down; the card never re-fetches.
export interface VariantSnapshotEntry {
  readonly productId: string;
  readonly variantId: string;
  readonly productTitle: string;
  readonly color: string | null;
}

export interface ColorReferenceHexById {
  /** Map key shape: `${productId}|${colorLabel}` → hex. */
  readonly get: (productId: string, colorLabel: string) => string | null;
}

export interface ReviewCardBinding {
  readonly id: string;
  readonly assetId: string;
  readonly thumbnailUrl: string;
  readonly confidence: number | null;
  readonly proposedProductShopifyId: string | null;
  readonly proposedVariantShopifyId: string | null;
  readonly proposedColor: string | null;
  readonly proposedRole: BindingRole | null;
  // Issue #18 — why this binding is here (set by the worker at classify
  // time): LOW_MATTING_CONFIDENCE → look at the cutout, LOW_CHIP_CONFIDENCE
  // → look at the proposed chips. Null when the binding is failure-driven
  // (#17) or pre-#18 legacy.
  readonly reviewReason: BindingReviewReason | null;
  readonly failureReason: string | null;
}

interface MutationPayload {
  productShopifyId?: string;
  variantShopifyId?: string;
  role?: BindingRole;
}

export interface ReviewCardProps {
  readonly binding: ReviewCardBinding;
  readonly snapshot: readonly VariantSnapshotEntry[];
  readonly colorReferences: ColorReferenceHexById;
  /**
   * Called when the merchant resolves the card (Accept or Reject succeeds).
   * The parent removes the card from its list with a CSS fade-out (the
   * removal triggers from React state — the parent owns the list).
   */
  readonly onResolved: (bindingId: string, nextState: BindingReviewState) => void;
}

function decorateColorLabel(
  color: string,
  hasReference: boolean,
): string {
  // Raw Unicode in <s-option> label is the chosen approach (see header
  // comment). ▣ = reference present, ▢ = reference missing. Visual parity
  // with the ColorSwatch component beside the Color select.
  return `${hasReference ? "▣" : "▢"} ${color}`;
}

export function ReviewCard({
  binding,
  snapshot,
  colorReferences,
  onResolved,
}: ReviewCardProps) {
  const { t } = useTranslation();

  // Local edits the merchant has made via the chips. Initialized to the
  // proposed_* values. The Accept payload reflects the latest values.
  const [productId, setProductId] = useState<string>(
    binding.proposedProductShopifyId ?? "",
  );
  const [variantId, setVariantId] = useState<string>(
    binding.proposedVariantShopifyId ?? "",
  );
  const [role, setRole] = useState<BindingRole>(
    binding.proposedRole ?? "HERO",
  );

  // Per-button pending state (project_polaris_layout_rules — every action
  // button gets its own loading flag to block double-clicks).
  const [acceptPending, setAcceptPending] = useState(false);
  const [rejectPending, setRejectPending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Last-attempted mutation, for Retry.
  const [lastAttempt, setLastAttempt] = useState<
    { kind: "accept"; payload: MutationPayload } | { kind: "reject" } | null
  >(null);

  // Derive Product, Color, Variant options from the snapshot. Memoize so the
  // option arrays are stable across re-renders for <s-select> reconciliation.
  const productsInScope = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of snapshot) {
      if (!seen.has(row.productId)) {
        seen.set(row.productId, row.productTitle);
      }
    }
    return Array.from(seen, ([id, title]) => ({ id, title }));
  }, [snapshot]);

  // Colors available for the currently-selected product (deduped, non-null).
  const colorsForCurrentProduct = useMemo(() => {
    const seen = new Set<string>();
    const out: { color: string; hasReference: boolean }[] = [];
    for (const row of snapshot) {
      if (row.productId !== productId) continue;
      if (!row.color) continue;
      if (seen.has(row.color)) continue;
      seen.add(row.color);
      out.push({
        color: row.color,
        hasReference: colorReferences.get(productId, row.color) !== null,
      });
    }
    return out;
  }, [snapshot, productId, colorReferences]);

  // What's the current Color the chip is "on"? Derive from the currently-
  // selected variant's color in the snapshot. Color is variant-encoded — we
  // don't carry a separate color state.
  const currentColor = useMemo<string | null>(() => {
    const row = snapshot.find((r) => r.variantId === variantId);
    return row?.color ?? binding.proposedColor;
  }, [snapshot, variantId, binding.proposedColor]);

  // Reference hex for the currently-selected (product, color).
  const currentColorHex = useMemo<string | null>(() => {
    if (!productId || !currentColor) return null;
    return colorReferences.get(productId, currentColor);
  }, [productId, currentColor, colorReferences]);

  // Translate a Color chip change to the matching variantShopifyId. If no
  // variant matches (snapshot incomplete or stale), keep the current
  // variant — the server will surface the inconsistency on bind.
  const onColorChange = useCallback(
    (nextColor: string) => {
      const match = snapshot.find(
        (r) => r.productId === productId && r.color === nextColor,
      );
      if (match) setVariantId(match.variantId);
    },
    [snapshot, productId],
  );

  // Switching products: pick the first variant of the new product as a
  // safe default; the merchant can refine via the Color chip.
  const onProductChange = useCallback(
    (nextProductId: string) => {
      setProductId(nextProductId);
      const firstVariant = snapshot.find((r) => r.productId === nextProductId);
      if (firstVariant) setVariantId(firstVariant.variantId);
    },
    [snapshot],
  );

  const buildAcceptPayload = useCallback((): MutationPayload => {
    // Only send fields that diff from proposed_* so the server distinguishes
    // ACCEPTED (no diff) vs CORRECTED (any diff) on its own.
    const payload: MutationPayload = {};
    if (productId !== (binding.proposedProductShopifyId ?? "")) {
      payload.productShopifyId = productId;
    }
    if (variantId !== (binding.proposedVariantShopifyId ?? "")) {
      payload.variantShopifyId = variantId;
    }
    if (role !== (binding.proposedRole ?? "HERO")) {
      payload.role = role;
    }
    return payload;
  }, [
    productId,
    variantId,
    role,
    binding.proposedProductShopifyId,
    binding.proposedVariantShopifyId,
    binding.proposedRole,
  ]);

  const runMutation = useCallback(
    async (kind: "accept" | "reject", payload?: MutationPayload) => {
      const url = `/app/api/bindings/${binding.id}/${kind}`;
      const init: RequestInit = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: kind === "accept" ? JSON.stringify(payload ?? {}) : undefined,
      };
      const res = await fetch(url, init);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
    },
    [binding.id],
  );

  const handleAccept = useCallback(async () => {
    if (acceptPending || rejectPending) return;
    const payload = buildAcceptPayload();
    setAcceptPending(true);
    setErrorMessage(null);
    setLastAttempt({ kind: "accept", payload });
    try {
      await runMutation("accept", payload);
      // Determine the next state for the parent's bookkeeping. The server
      // is authoritative; this is just a hint for analytics / UI tone.
      const nextState: BindingReviewState =
        Object.keys(payload).length > 0 ? "CORRECTED" : "ACCEPTED";
      onResolved(binding.id, nextState);
    } catch {
      setAcceptPending(false);
      setErrorMessage(t("drops.review.rollbackBanner"));
    }
  }, [
    acceptPending,
    rejectPending,
    buildAcceptPayload,
    runMutation,
    onResolved,
    binding.id,
    t,
  ]);

  const handleReject = useCallback(async () => {
    if (acceptPending || rejectPending) return;
    setRejectPending(true);
    setErrorMessage(null);
    setLastAttempt({ kind: "reject" });
    try {
      await runMutation("reject");
      onResolved(binding.id, "REJECTED");
    } catch {
      setRejectPending(false);
      setErrorMessage(t("drops.review.rollbackBanner"));
    }
  }, [acceptPending, rejectPending, runMutation, onResolved, binding.id, t]);

  const handleRetry = useCallback(async () => {
    if (!lastAttempt) return;
    if (lastAttempt.kind === "accept") {
      await handleAccept();
    } else {
      await handleReject();
    }
  }, [lastAttempt, handleAccept, handleReject]);

  const confidencePct =
    binding.confidence === null ? null : Math.round(binding.confidence * 100);

  return (
    <s-box padding="large" border="base" borderRadius="base" background="base">
      <s-stack direction="block" gap="base">
        {/* Per-card rollback banner. Only renders when a mutation failed and
            the card is back in the list. */}
        {errorMessage !== null && (
          <s-banner tone="critical">
            <s-paragraph>{errorMessage}</s-paragraph>
            <s-button slot="primary-action" onClick={handleRetry}>
              {t("drops.review.retry")}
            </s-button>
          </s-banner>
        )}

        <s-stack direction="inline" gap="large" alignItems="start">
          <s-thumbnail src={binding.thumbnailUrl} alt="" size="large" />

          <s-stack direction="block" gap="base">
            {/* Match confidence header. Bindings without a confidence value
                (typically #17 bind-failure-driven) show the failureReason
                instead. */}
            {confidencePct !== null && (
              <s-text type="strong">
                {t("drops.review.matchConfidence", { pct: confidencePct })}
              </s-text>
            )}

            {/* Why-am-I-here chip (issue #18 scope addition). Tells the
                merchant where to look: at the matted output or at the
                proposed chips. Failure-driven bindings (#17) carry a null
                reviewReason and surface their cause via failureReason
                below — no chip in that case to avoid duplicating the
                signal. */}
            {binding.reviewReason !== null && (
              <s-badge
                tone={
                  binding.reviewReason === "LOW_MATTING_CONFIDENCE"
                    ? "warning"
                    : "caution"
                }
                icon={
                  binding.reviewReason === "LOW_MATTING_CONFIDENCE"
                    ? "image-magic"
                    : "question-circle"
                }
              >
                {t(`drops.review.reason.${binding.reviewReason}`)}
              </s-badge>
            )}

            {binding.failureReason !== null && (
              <s-text tone="critical">
                {t("drops.review.shopifyFailureReason", {
                  reason: binding.failureReason,
                })}
              </s-text>
            )}

            {/* Product chip */}
            <s-select
              label={t("drops.review.product")}
              name="product"
              value={productId}
              onChange={(e) =>
                onProductChange((e.target as HTMLSelectElement).value)
              }
            >
              {productsInScope.map((p) => (
                <s-option key={p.id} value={p.id}>
                  {p.title}
                </s-option>
              ))}
            </s-select>

            {/* Color chip — decorated label + sibling swatch */}
            <s-stack direction="inline" gap="small" alignItems="end">
              <s-select
                label={t("drops.review.color")}
                name="color"
                value={currentColor ?? ""}
                onChange={(e) =>
                  onColorChange((e.target as HTMLSelectElement).value)
                }
              >
                {colorsForCurrentProduct.map(({ color, hasReference }) => (
                  <s-option key={color} value={color}>
                    {decorateColorLabel(color, hasReference)}
                  </s-option>
                ))}
              </s-select>
              <ColorSwatch
                hex={currentColorHex}
                title={
                  currentColorHex ??
                  t("drops.review.swatchMissingTitle") ??
                  undefined
                }
                size={20}
              />
            </s-stack>

            {/* Role chip */}
            <s-select
              label={t("drops.review.role")}
              name="role"
              value={role}
              onChange={(e) =>
                setRole((e.target as HTMLSelectElement).value as BindingRole)
              }
            >
              <s-option value="HERO">{t("drops.review.roleHero")}</s-option>
              <s-option value="GALLERY">
                {t("drops.review.roleGallery")}
              </s-option>
            </s-select>
          </s-stack>
        </s-stack>

        {/* Action row */}
        <s-stack direction="inline" gap="base" justifyContent="end">
          <s-button
            variant="tertiary"
            tone="critical"
            loading={rejectPending}
            onClick={handleReject}
          >
            {t("drops.review.reject")}
          </s-button>
          <s-button
            variant="primary"
            loading={acceptPending}
            onClick={handleAccept}
          >
            {t("drops.review.accept")}
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}
