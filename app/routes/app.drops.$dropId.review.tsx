// /app/drops/:dropId/review — the Review Queue (issue #18).
//
// The merchant's correction surface for low-confidence VLM matches. Lists
// every Binding for the Drop where reviewState = PENDING_REVIEW, sorted
// lowest-confidence first (nulls first — failure-driven PENDING_REVIEWs from
// #17 have no confidence and warrant the most attention). Each row is a
// ReviewCard with editable Product/Color/Role chips, a color reference
// swatch, and Accept / Reject buttons; the page-level "Finish Drop" stays
// disabled until pendingReviewCount === 0, then fires PIPELINE_DRAINED via
// /app/api/drops/:id/finish.
//
// Auth + state-routing mirror app.drops.$dropId.processing.tsx — earlier
// drop states bounce to the wizard step they belong on, and COMPLETED /
// ARCHIVED bounce forward to the summary route.
//
// Polaris Web Components only (ADR 0005). i18n via react-i18next.

import type { LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useRef, useState } from "react";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { signGet } from "../lib/r2/storage";
import { DropWizardHeader } from "../components/DropWizardHeader";
import {
  ReviewCard,
  type ColorReferenceHexById,
  type ReviewCardBinding,
  type VariantSnapshotEntry,
} from "../components/ReviewCard";
import type { BindingReviewState, DropState } from "@prisma/client";
import type { VariantSnapshotRow } from "../lib/shopify/variantSnapshot";

const THUMB_TTL_SECONDS = 60 * 60;

interface LoaderShape {
  readonly dropId: string;
  readonly dropState: DropState;
  readonly bindings: readonly ReviewCardBinding[];
  readonly variantSnapshot: readonly VariantSnapshotEntry[];
  readonly colorReferenceIndex: Record<string, string>;
  readonly pendingReviewCount: number;
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const { shop } = await requireActiveSubscription({ shopDomain: session.shop, db });

  const dropId = params.dropId;
  if (!dropId) {
    throw new Response("missing_drop_id", { status: 400 });
  }

  const drop = await db.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true, state: true, variantSnapshot: true, scopedProductIds: true },
  });
  if (!drop) {
    throw new Response("drop_not_found", { status: 404 });
  }

  // State-routing — mirror processing.tsx. The Review step is only meaningful
  // while the Drop is in PROCESSING; earlier states belong to the upload /
  // scope steps and later states belong to the summary.
  if (drop.state === "DRAFT") {
    return redirect(`/app/drops/new/scope?dropId=${drop.id}`);
  }
  if (drop.state === "SCOPED" || drop.state === "UPLOADING") {
    return redirect(`/app/drops/new/upload?dropId=${drop.id}`);
  }
  if (drop.state === "COMPLETED" || drop.state === "ARCHIVED") {
    return redirect(`/app/drops/${drop.id}/summary`);
  }

  // Load every PENDING_REVIEW binding. Null confidences sort first
  // (failure-driven PENDING_REVIEWs from #17 have no confidence and warrant
  // the most attention).
  const rawBindings = await db.binding.findMany({
    where: { dropId: drop.id, reviewState: "PENDING_REVIEW" },
    orderBy: [{ confidence: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    select: {
      id: true,
      assetId: true,
      confidence: true,
      proposedProductShopifyId: true,
      proposedVariantShopifyId: true,
      proposedColor: true,
      proposedRole: true,
      // reviewReason distinguishes LOW_MATTING_CONFIDENCE (look at the
      // matted output) from LOW_CHIP_CONFIDENCE (look at the proposed
      // chips). The Review Queue surfaces which path landed the binding
      // here so the merchant knows what to look at.
      reviewReason: true,
      failureReason: true,
      asset: { select: { id: true, r2KeyProcessed: true, r2KeyRaw: true } },
    },
  });

  // Sign processed (or raw fallback) thumbnail URLs once at load time. The
  // ReviewCard never re-signs — TTL is 1h, which exceeds the time a merchant
  // spends triaging a single Drop.
  const bindings: ReviewCardBinding[] = await Promise.all(
    rawBindings.map(async (b) => ({
      id: b.id,
      assetId: b.assetId,
      thumbnailUrl: await signGet(
        b.asset.r2KeyProcessed ?? b.asset.r2KeyRaw,
        { ttlSeconds: THUMB_TTL_SECONDS },
      ),
      confidence: b.confidence,
      proposedProductShopifyId: b.proposedProductShopifyId,
      proposedVariantShopifyId: b.proposedVariantShopifyId,
      proposedColor: b.proposedColor,
      proposedRole: b.proposedRole,
      reviewReason: b.reviewReason,
      failureReason: b.failureReason,
    })),
  );

  // Drop.variantSnapshot is Prisma's Json? — at runtime it's an array of
  // VariantSnapshotRow (see app/lib/shopify/variantSnapshot.ts). Narrow once
  // here and only thread the fields the card consumes.
  const snapshotRaw =
    (drop.variantSnapshot as unknown as VariantSnapshotRow[] | null) ?? [];
  const variantSnapshot: VariantSnapshotEntry[] = snapshotRaw
    .filter((row) => drop.scopedProductIds.includes(row.productId))
    .map((row) => ({
      productId: row.productId,
      variantId: row.variantId,
      productTitle: row.productTitle,
      color: row.color,
    }));

  // ColorReference index keyed by `${productShopifyId}|${colorLabel}` → hex.
  // Drives the ▣ / ▢ decoration in the Color dropdown options and the
  // ColorSwatch beside each card's Color select. Per ADR 0002 this is the
  // moat surface — the merchant looks at the photo and the reference at the
  // same time.
  const colorRefs = await db.colorReference.findMany({
    where: {
      shopId: shop.id,
      productShopifyId: { in: drop.scopedProductIds },
    },
    select: { productShopifyId: true, colorLabel: true, hex: true },
  });
  const colorReferenceIndex: Record<string, string> = {};
  for (const r of colorRefs) {
    if (r.hex !== null) {
      colorReferenceIndex[`${r.productShopifyId}|${r.colorLabel}`] = r.hex;
    }
  }

  const payload: LoaderShape = {
    dropId: drop.id,
    dropState: drop.state,
    bindings,
    variantSnapshot,
    colorReferenceIndex,
    pendingReviewCount: bindings.length,
  };
  return payload;
};

export default function ReviewQueuePage() {
  const data = useLoaderData<typeof loader>();
  const { t } = useTranslation();
  const navigate = useNavigate();

  // Component-local list — source of truth for "what still needs review".
  // Optimistic resolutions drop entries here without re-fetching the loader.
  const [bindings, setBindings] = useState<readonly ReviewCardBinding[]>(
    data.bindings,
  );
  // Cards mid-fade-out — keep them in the DOM tree for ~200ms after
  // resolution so the opacity transition can run, then drop them.
  const [removingIds, setRemovingIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [finishPending, setFinishPending] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  // Synchronous double-click guard. setFinishPending is async (React batches
  // it through the next render), so a second click in the same animation
  // frame still sees finishPending === false in the captured closure and
  // would POST a second time — the second request then races the worker's
  // auto-completion (worker/lib/maybeCompleteDrop.ts fires PIPELINE_DRAINED
  // from bind-shopify et al.) and lands 409 invalid_drop_state on a Drop
  // the merchant only "clicked once".
  const finishInFlightRef = useRef(false);

  // Wrap the loader-supplied object in the .get accessor the ReviewCard
  // expects. Stable identity so memoization in the card holds.
  const colorReferences = useMemo<ColorReferenceHexById>(
    () => ({
      get: (productId: string, colorLabel: string) =>
        data.colorReferenceIndex[`${productId}|${colorLabel}`] ?? null,
    }),
    [data.colorReferenceIndex],
  );

  const handleResolved = useCallback(
    (bindingId: string, _next: BindingReviewState) => {
      // Stage 1: mark removing → triggers the card's fade-out (CSS).
      setRemovingIds((prev) => {
        const next = new Set(prev);
        next.add(bindingId);
        return next;
      });
      // Stage 2: drop it from the list after the transition completes.
      window.setTimeout(() => {
        setBindings((prev) => prev.filter((b) => b.id !== bindingId));
        setRemovingIds((prev) => {
          const next = new Set(prev);
          next.delete(bindingId);
          return next;
        });
      }, 200);
    },
    [],
  );

  const handleFinish = useCallback(async () => {
    if (finishInFlightRef.current || bindings.length > 0) return;
    finishInFlightRef.current = true;
    setFinishPending(true);
    setFinishError(null);
    try {
      const res = await fetch(`/app/api/drops/${data.dropId}/finish`, {
        method: "POST",
      });
      if (res.ok) {
        const body = (await res.json()) as { redirectTo: string };
        navigate(body.redirectTo);
        return;
      }
      // Catch-up path: the worker can win the race against the click —
      // bind-shopify (and every terminal worker hop) calls
      // maybeCompleteDrop, which fires PIPELINE_DRAINED → COMPLETED the
      // moment all assets are terminal and zero bindings remain
      // PENDING_REVIEW. When that happens the server returns 409
      // invalid_drop_state with detail.state === "COMPLETED"; the merchant
      // didn't do anything wrong, they just clicked a button the worker
      // had already retired. Forward them to /summary — the same place
      // the loader's COMPLETED → /summary redirect would land them on a
      // fresh page load.
      const body = (await res.json().catch(() => ({}))) as {
        code?: string;
        detail?: { state?: string };
      };
      if (
        body.code === "invalid_drop_state" &&
        (body.detail?.state === "COMPLETED" ||
          body.detail?.state === "ARCHIVED")
      ) {
        navigate(`/app/drops/${data.dropId}/summary`);
        return;
      }
      setFinishError(t("drops.review.rollbackBanner"));
      setFinishPending(false);
      finishInFlightRef.current = false;
    } catch {
      setFinishError(t("drops.review.rollbackBanner"));
      setFinishPending(false);
      finishInFlightRef.current = false;
    }
  }, [bindings.length, data.dropId, navigate, t]);

  const pendingReviewCount = bindings.length;
  const titleKey =
    pendingReviewCount === 1 ? "drops.review.titleOne" : "drops.review.title";

  return (
    <s-page heading={t(titleKey, { count: pendingReviewCount })}>
      <DropWizardHeader
        currentStep="review"
        dropId={data.dropId}
        dropState={data.dropState}
      />

      <s-section>
        <s-stack direction="block" gap="large">
          <s-text color="subdued">{t("drops.review.subheading")}</s-text>

          {pendingReviewCount === 0 && (
            <s-banner tone="success">
              <s-paragraph>{t("drops.review.empty")}</s-paragraph>
            </s-banner>
          )}

          {/* Card stack. Each card wraps in a div that owns the fade-out
              transition; React keeps the node mounted for ~200ms after
              optimistic removal so the opacity animation can run before
              we drop it from state. */}
          <s-stack direction="block" gap="large">
            {bindings.map((b) => {
              const removing = removingIds.has(b.id);
              return (
                <div
                  key={b.id}
                  style={{
                    opacity: removing ? 0 : 1,
                    transition: "opacity 200ms ease-out",
                    pointerEvents: removing ? "none" : "auto",
                  }}
                >
                  <ReviewCard
                    binding={b}
                    snapshot={data.variantSnapshot}
                    colorReferences={colorReferences}
                    onResolved={handleResolved}
                  />
                </div>
              );
            })}
          </s-stack>

          {finishError !== null && (
            <s-banner tone="critical">
              <s-paragraph>{finishError}</s-paragraph>
            </s-banner>
          )}

          {/* Finish Drop button row */}
          <s-stack direction="inline" gap="base" justifyContent="end">
            {pendingReviewCount > 0 && (
              <s-text color="subdued">
                {t("drops.review.finishDropDisabledHelp")}
              </s-text>
            )}
            <s-button
              variant="primary"
              disabled={pendingReviewCount > 0}
              loading={finishPending}
              onClick={handleFinish}
            >
              {t("drops.review.finishDrop")}
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}
