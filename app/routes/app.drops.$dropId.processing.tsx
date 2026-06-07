// /app/drops/:dropId/processing — the Processing screen (issue #16).
//
// The wizard step the merchant lands on after "Process N photos". Shows live
// pipeline progress driven by the SSE channel: overall progress + ETA, three
// per-stage bars, a virtualized thumbnail grid whose cells flip raw→processed
// as bg_removed events arrive, an "Email me when done" toggle, and a
// pending-review count banner. Auto-redirects to the next step when the Drop
// transitions to COMPLETED mid-view.
//
// fs-routes filename: app.drops.$dropId.processing.tsx → /app/drops/:dropId/
// processing (the canonical URL the wizard header + upload page link to). This
// route nests only under app.drops (whose _index loader returns null) and
// app.tsx (the auth boundary, no redirect), so it is NOT subject to the
// parent-loader-bounce trap that required app.drops.new_.tsx's trailing `_`.
//
// Polaris Web Components only (ADR 0005). React renders the host elements.

import type { LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { AssetPipelineStatus, DropState } from "@prisma/client";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { signGet } from "../lib/r2/storage";
import { DropWizardHeader } from "../components/DropWizardHeader";
import { ProgressBar } from "../components/ProgressBar";
import { StageRow, type StageRowStatus } from "../components/StageRow";
import {
  VirtualizedThumbGrid,
  type ThumbGridAsset,
} from "../components/VirtualizedThumbGrid";
import { useEventSource } from "../hooks/useEventSource";

const THUMB_TTL_SECONDS = 60 * 60; // 1h per PRD.

// Stage-progress derivation: an asset is "past" a stage if its status is at or
// beyond the stage's completion. Ordered pipeline states for comparison.
const PIPELINE_ORDER: readonly AssetPipelineStatus[] = [
  "PENDING_UPLOAD",
  "UPLOADED",
  "BG_REMOVING",
  "BG_REMOVED",
  "CLASSIFYING",
  "CLASSIFIED",
  "BINDING_TO_SHOPIFY",
  "BOUND",
];

function rank(status: AssetPipelineStatus): number {
  const i = PIPELINE_ORDER.indexOf(status);
  // FAILED / REJECTED are terminal but not "progressing"; treat as -1 so they
  // don't inflate stage counts, while still counting toward overall "done".
  return i;
}

const TERMINAL: ReadonlySet<AssetPipelineStatus> = new Set([
  "BOUND",
  "FAILED",
  "REJECTED",
]);

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const { shop } = await requireActiveSubscription({ shopDomain: session.shop, db });

  const dropId = params.dropId;
  if (!dropId) {
    throw new Response("missing_drop_id", { status: 400 });
  }

  const drop = await db.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true, state: true },
  });
  if (!drop) {
    throw new Response("drop_not_found", { status: 404 });
  }

  // Smart routing: this screen is only for an actively-processing Drop. Earlier
  // states belong to the upload/scope steps; once COMPLETED, the merchant moves
  // on to review/summary.
  if (drop.state === "DRAFT") {
    return redirect(`/app/drops/new/scope?dropId=${drop.id}`);
  }
  if (drop.state === "SCOPED" || drop.state === "UPLOADING") {
    return redirect(`/app/drops/new/upload?dropId=${drop.id}`);
  }
  if (drop.state === "COMPLETED" || drop.state === "ARCHIVED") {
    // A finished Drop belongs on the summary, not the (now-empty) review queue
    // (issue #20). Matches routeForDrop(COMPLETED) === /summary.
    return redirect(`/app/drops/${drop.id}/summary`);
  }

  const [assets, pendingReviewCount, dropRow] = await Promise.all([
    db.asset.findMany({
      where: { dropId: drop.id },
      select: { id: true, pipelineStatus: true, r2KeyRaw: true, r2KeyProcessed: true },
      orderBy: { createdAt: "asc" },
    }),
    db.binding.count({ where: { dropId: drop.id, reviewState: "PENDING_REVIEW" } }),
    db.drop.findUniqueOrThrow({ where: { id: drop.id }, select: { emailWhenDone: true } }),
  ]);

  // Mint initial signed thumbnail URLs: processed where available, else raw.
  const assetThumbs: ThumbGridAsset[] = await Promise.all(
    assets.map(async (a) => ({
      id: a.id,
      pipelineStatus: a.pipelineStatus,
      rawUrl: await signGet(a.r2KeyRaw, { ttlSeconds: THUMB_TTL_SECONDS }),
      processedUrl: a.r2KeyProcessed
        ? await signGet(a.r2KeyProcessed, { ttlSeconds: THUMB_TTL_SECONDS })
        : null,
    })),
  );

  return {
    dropId: drop.id,
    state: drop.state,
    emailWhenDone: dropRow.emailWhenDone,
    assets: assetThumbs,
    pendingReviewCount,
  };
};

interface ProgressCounts {
  done: number;
  total: number;
  bgRemoval: number;
  classify: number;
  bind: number;
}

function deriveCounts(
  base: readonly ThumbGridAsset[],
  live: ReadonlyMap<string, { pipelineStatus: AssetPipelineStatus }>,
): ProgressCounts {
  const total = base.length;
  let done = 0;
  let bgRemoval = 0;
  let classify = 0;
  let bind = 0;

  for (const asset of base) {
    const status = live.get(asset.id)?.pipelineStatus ?? asset.pipelineStatus;
    if (TERMINAL.has(status)) done += 1;
    const r = rank(status);
    if (r >= rank("BG_REMOVED")) bgRemoval += 1;
    if (r >= rank("CLASSIFIED")) classify += 1;
    if (status === "BOUND") bind += 1;
  }

  return { done, total, bgRemoval, classify, bind };
}

// Per-stage status for the checklist UI. The pipeline runs stages in
// parallel, so multiple stages can be "active" at once — every stage with
// in-flight work (0 < done < total) expands to show its progress bar;
// untouched (done === 0) and finished (done >= total) stages collapse.
function stageStatus(done: number, total: number): StageRowStatus {
  if (total === 0 || done === 0) return "upcoming";
  if (done >= total) return "completed";
  return "active";
}

function formatEta(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m <= 0) return `${s} sec`;
  return `${m} min ${s} sec`;
}

export default function ProcessingPage() {
  const data = useLoaderData<typeof loader>();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const { assets: liveAssets, dropState, isReconnecting } = useEventSource(
    data.dropId,
  );
  const addMore = useFetcher();

  // Elapsed time from first mount, for the linear ETA estimate.
  const [startedAt] = useState(() => Date.now());
  const [emailOn, setEmailOn] = useState(data.emailWhenDone);
  const [emailPending, setEmailPending] = useState(false);

  // "Taking a moment" tip banner — surfaced after 30s on the page so the
  // merchant understands they can close the tab and let email-when-done
  // carry the rest. Kept reactive (not just startedAt-derived) so render
  // updates when the threshold crosses without depending on another tick.
  const [slowElapsed, setSlowElapsed] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSlowElapsed(true), 30_000);
    return () => window.clearTimeout(id);
  }, []);

  // "Add more photos" — only the live-SSE state matters here. The loader's
  // state is the initial snapshot; if the Drop completes mid-view the SSE
  // hook updates dropState and we hide the affordance without a reload.
  // The action returns a 302 to /app/drops/new/upload?dropId=..., which the
  // fetcher follows natively — no client-side navigate() needed.
  const effectiveState = (dropState ?? data.state) as DropState;
  const canAddMore = effectiveState === "PROCESSING";

  const counts = useMemo(
    () => deriveCounts(data.assets, liveAssets),
    [data.assets, liveAssets],
  );

  // Pending-review count comes from the loader. The wire asset_update shape
  // (assetId + pipelineStatus) intentionally doesn't carry a binding's
  // reviewState, so we can't derive the live count from SSE without widening
  // the contract (out of scope — #18 owns the Review Queue). The count is
  // accurate at load and the completion auto-redirect supersedes it; a deeper
  // live count is a follow-up. Shown only when > 0, per the wireframe.
  const pendingReviewCount = data.pendingReviewCount;

  // ETA has three real states, not two — the previous (null | number)
  // shape collapsed "no data yet" and "all assets bound" into the same
  // null, which is why the page showed "Estimating…" with three full
  // bars. We now distinguish them so the render can speak honestly:
  //   estimating  — counts.done === 0, can't extrapolate yet.
  //   done        — counts.done >= counts.total, work is finished and
  //                 we're waiting for the server to flip dropState to
  //                 COMPLETED before the auto-redirect fires.
  //   { seconds } — linear extrapolation from elapsed / done.
  const eta = useMemo<
    "estimating" | "done" | { seconds: number }
  >(() => {
    if (counts.total > 0 && counts.done >= counts.total) return "done";
    if (counts.done === 0) return "estimating";
    const elapsedSec = (Date.now() - startedAt) / 1000;
    const perAsset = elapsedSec / counts.done;
    const remaining = counts.total - counts.done;
    return { seconds: perAsset * remaining };
  }, [counts.done, counts.total, startedAt]);

  // Auto-redirect when the Drop advances to COMPLETED mid-view. Route straight
  // to /summary (issue #20) — the worker fires PIPELINE_DRAINED → COMPLETED
  // only once every binding is resolved (no PENDING_REVIEW remains), so there
  // is nothing left to review. The previous hop to /review just bounced
  // forward (review's loader redirects COMPLETED → /summary); going direct
  // avoids the double hop and matches routeForDrop(COMPLETED) === /summary.
  useEffect(() => {
    if (dropState === "COMPLETED" || dropState === "ARCHIVED") {
      navigate(`/app/drops/${data.dropId}/summary`);
    }
  }, [dropState, data.dropId, navigate]);

  const toggleEmail = useCallback(async () => {
    if (emailPending) return;
    const next = !emailOn;
    setEmailOn(next); // optimistic
    setEmailPending(true);
    try {
      const res = await fetch(`/app/api/drops/${data.dropId}/email-when-done`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (res.ok) {
        const body = (await res.json()) as { emailWhenDone: boolean };
        setEmailOn(body.emailWhenDone);
      } else {
        setEmailOn(!next); // revert on failure
      }
    } catch {
      setEmailOn(!next);
    } finally {
      setEmailPending(false);
    }
  }, [data.dropId, emailOn, emailPending]);

  return (
    <s-page heading={t("drops.processing.title")}>
      {/* Action slots on s-page must hold bare s-button elements — wrapping
        a button in <addMore.Form slot="secondary-actions"> puts the slot
        on the form and Polaris ignores it (see project_polaris_layout_rules
        memory). Slot name is "secondary-actions" (plural) per Polaris docs
        — singular "secondary-action" is silently dropped and the button
        lands in the page body. Both buttons stay in secondary-actions
        because the Processing screen has no merchant-driven "next step"
        (forward motion auto-fires on COMPLETED); Add more carries
        variant="primary" to be visually dominant within that slot, Email
        is variant="secondary" so it actually renders as a button rather
        than as bare tertiary text. */}
      <s-button
        slot="secondary-actions"
        variant="secondary"
        loading={emailPending}
        onClick={toggleEmail}
      >
        {emailOn
          ? t("drops.processing.emailWhenDoneOn")
          : t("drops.processing.emailWhenDone")}
      </s-button>

      {canAddMore && (
        <s-button
          slot="secondary-actions"
          variant="primary"
          loading={addMore.state !== "idle"}
          onClick={() =>
            addMore.submit(null, {
              method: "post",
              action: `/app/api/drops/${data.dropId}/add-more-photos`,
            })
          }
        >
          {t("drops.processing.addMorePhotos")}
        </s-button>
      )}

      <DropWizardHeader
        currentStep="processing"
        dropId={data.dropId}
        dropState={effectiveState}
      />

      <s-section>
        <s-stack direction="block" gap="large">
          {isReconnecting && (
            <s-banner tone="warning">
              <s-paragraph>{t("drops.processing.reconnecting")}</s-paragraph>
            </s-banner>
          )}

          {slowElapsed && !emailOn && counts.done < counts.total && (
            <s-banner tone="info">
              <s-paragraph>
                {t("drops.processing.slowTipPrefix")}
                <s-link
                  href="javascript:void(0)"
                  onClick={() => {
                    void toggleEmail();
                  }}
                >
                  {t("drops.processing.slowTipCta")}
                </s-link>
              </s-paragraph>
            </s-banner>
          )}

          {/* Overall progress */}
          <s-box padding="large" borderWidth="base" borderRadius="base">
            <s-stack direction="block" gap="base large-100" alignItems="center">
              <s-stack direction="inline" gap="base">
                <s-heading>
                  {t("drops.processing.photosCount", {
                    done: counts.done,
                    total: counts.total,
                  })}
                </s-heading>
                <s-text color="subdued">
                  {eta === "estimating"
                    ? t("drops.processing.etaEstimating")
                    : eta === "done"
                      ? t("drops.processing.etaAllDone")
                      : t("drops.processing.eta", {
                          eta: formatEta(eta.seconds),
                        })}
                </s-text>
              </s-stack>
              <s-box inlineSize="100%">
                <ProgressBar
                  value={counts.done}
                  max={counts.total}
                  size="large"
                />
              </s-box>
            </s-stack>
          </s-box>

          {/* Per-stage breakdown — checklist style: collapsed lines for
            completed/upcoming stages, full row with bar for in-flight
            stages. Looser gap so the active row's bar breathes a bit
            without dwarfing the collapsed rows around it. */}
          <s-box padding="large" borderWidth="base" borderRadius="base">
            <s-stack direction="block" gap="large-100">
              <s-heading>{t("drops.processing.stagesHeading")}</s-heading>
              <StageRow
                label={t("drops.processing.stageBgRemoval")}
                done={counts.bgRemoval}
                total={counts.total}
                status={stageStatus(counts.bgRemoval, counts.total)}
              />
              <StageRow
                label={t("drops.processing.stageClassify")}
                done={counts.classify}
                total={counts.total}
                status={stageStatus(counts.classify, counts.total)}
              />
              <StageRow
                label={t("drops.processing.stageBind")}
                done={counts.bind}
                total={counts.total}
                status={stageStatus(counts.bind, counts.total)}
              />
            </s-stack>
          </s-box>

          {/* Virtualized thumbnail grid — tone-colored badges in each cell
            corner are self-explanatory (green ✓ = done, red ⚠ = error,
            etc.), so the prior text legend below has been removed. */}
          <s-box padding="large" borderWidth="base" borderRadius="base">
            <VirtualizedThumbGrid
              assets={data.assets}
              liveAssets={liveAssets}
            />
          </s-box>

          {pendingReviewCount > 0 && (
            <s-banner tone="info">
              <s-text>
                {t("drops.processing.needsReview", {
                  count: pendingReviewCount,
                })}
              </s-text>
            </s-banner>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}
