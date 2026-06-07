// /app/drops — the Drops list home view (issue #20, redesigned). Also rendered
// at /app (app._index.tsx re-exports this loader + component).
//
// Hybrid monitor + manage layout (see tasks/redesign-drops-index.md):
//   • Title bar with a "New Drop" primary-action button (the empty state owns
//     the single CTA instead, so the header button is suppressed there).
//   • Skip-trial banner — rendered in BOTH the empty and populated views when
//     the shop has an active offer (banner !== null), not empty-only.
//   • "In progress" s-section — a single-column list of ActiveDropRow status
//     rows for SCOPED/UPLOADING/PROCESSING Drops. Each shows a stage label
//     derived from the dominant pipeline status (deriveStage) — NOT a photo-
//     count progress bar — plus a thumbnail, relative start time, and
//     "Open Drop →". Attention rows (review / failure) sort to the top with an
//     emphasised badge. Poll-revalidated (useActivePoll) so stages stay current.
//     Hidden entirely when there are none.
//   • "Recent drops" s-section — RecentDropsTable: an s-table of
//     COMPLETED/ARCHIVED Drops with client-side status-filter chips + a sort
//     dropdown over the loaded set.
//   • Empty state (no Drops ever) — illustration + value statement + "Run your
//     first Drop" + "How DropShelf works →".
//
// "Open Drop" uses the loader-supplied routeForDrop path — the single source of
// truth (app/lib/drops/routeForDrop.ts) shared with the summary route's
// state-routing, so a click never lands on a step that immediately re-redirects.
//
// Auth: this loader re-calls authenticate.admin (mirrors the wizard step
// loaders — processing/review/upload all do). The parent app.tsx is still the
// shell boundary; re-authing here lets the loader resolve the shop for the
// Drop queries without a parent round-trip.
//
// Polaris Web Components only (ADR 0005). i18n via react-i18next.

import type { LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRouteLoaderData } from "react-router";
import { useTranslation } from "react-i18next";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import {
  findDropAssetCounts,
  findDropPhotoCounts,
  findDropsNeedingReview,
  findDropStageInfo,
  findDropThumbnailKeys,
  findHomeDrops,
  formatHoursSaved,
  MINUTES_SAVED_PER_PHOTO,
  routeForDrop,
} from "../lib/drops";
import { signGet } from "../lib/r2/storage";
import { useBillingRedirect } from "../hooks/useBillingRedirect";
import { useActivePoll } from "../hooks/useActivePoll";
import { ActiveDropRow, sortActiveDrops } from "../components/ActiveDropRow";
import { RecentDropsTable } from "../components/RecentDropsTable";
import type { AssetPipelineStatus, DropState } from "@prisma/client";
import type { action as skipTrialAction } from "./app.subscription.skip-trial";
import type { loader as appLoader } from "./app";

// Recent-drops cap. MVP has no historical dashboards / pagination
// (CONTEXT.md §Post-Drop Summary). 50 is generous — a merchant runs a handful
// of Drops a month — and bounds the query without a paging UI.
const RECENT_LIMIT = 50;

// Thumbnail signed-URL TTL. The home view poll-revalidates well inside this
// window, so a thumbnail URL is always re-signed before it can expire.
const THUMB_TTL_SECONDS = 10 * 60;

// Active-drop poll cadence. The stage-based card is only honest if it's current;
// 12s keeps the staleness window small without hammering the loader. Well inside
// THUMB_TTL_SECONDS so signed thumbnails never expire between ticks.
const POLL_INTERVAL_MS = 12_000;

interface InProgressCard {
  readonly id: string;
  readonly name: string;
  readonly state: DropState;
  readonly needsReview: boolean;
  readonly route: string;
  readonly processed: number;
  readonly total: number;
  // Active-card enrichment (T1): relative-time headline, stage label, and
  // thumbnail. dominantStatus is null when the Drop has no assets yet.
  readonly createdAtIso: string;
  readonly dominantStatus: AssetPipelineStatus | null;
  readonly hasFailure: boolean;
  readonly thumbnailUrl: string | null;
}

interface RecentRow {
  readonly id: string;
  readonly name: string;
  readonly state: DropState;
  readonly completedAtIso: string | null;
  readonly photoCount: number;
  readonly hoursSaved: string;
}

interface HomeLoaderData {
  readonly isEmpty: boolean;
  readonly inProgress: readonly InProgressCard[];
  readonly recent: readonly RecentRow[];
}

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<HomeLoaderData> => {
  const { session } = await authenticate.admin(request);
  const { shop } = await requireActiveSubscription({
    shopDomain: session.shop,
    db,
  });

  const { inProgress, recent, totalCount } = await findHomeDrops(
    db,
    shop.id,
    RECENT_LIMIT,
  );

  const inProgressIds = inProgress.map((d) => d.id);
  const recentIds = recent.map((d) => d.id);

  // Batched, no-N+1 enrichment: one grouped query each.
  const [needingReview, assetCounts, stageInfo, thumbKeys, photoCounts] =
    await Promise.all([
      findDropsNeedingReview(db, inProgressIds),
      findDropAssetCounts(db, inProgressIds),
      findDropStageInfo(db, inProgressIds),
      findDropThumbnailKeys(db, inProgressIds),
      findDropPhotoCounts(db, recentIds),
    ]);

  // Sign one thumbnail per active drop (raw fallback baked into the key
  // selection). Bounded by active-drop count — the recent list is text-only.
  const signedThumbs = await Promise.all(
    [...thumbKeys.entries()].map(
      async ([id, key]) =>
        [id, await signGet(key.r2Key, { ttlSeconds: THUMB_TTL_SECONDS })] as [
          string,
          string,
        ],
    ),
  );
  const thumbUrls = new Map<string, string>(signedThumbs);

  const inProgressCards: InProgressCard[] = inProgress.map((d) => {
    const needsReview = needingReview.has(d.id);
    const counts = assetCounts.get(d.id) ?? { total: 0, processed: 0 };
    const stage = stageInfo.get(d.id);
    return {
      id: d.id,
      name: d.name ?? "",
      state: d.state,
      needsReview,
      route: routeForDrop(d.state, d.id, needsReview),
      processed: counts.processed,
      total: counts.total,
      createdAtIso: d.createdAt.toISOString(),
      dominantStatus: stage?.dominantStatus ?? null,
      hasFailure: stage?.hasFailure ?? false,
      thumbnailUrl: thumbUrls.get(d.id) ?? null,
    };
  });

  const recentRows: RecentRow[] = recent.map((d) => {
    const photoCount = photoCounts.get(d.id) ?? 0;
    return {
      id: d.id,
      name: d.name ?? "",
      state: d.state,
      completedAtIso: d.completedAt ? d.completedAt.toISOString() : d.updatedAt.toISOString(),
      photoCount,
      hoursSaved: formatHoursSaved(photoCount * MINUTES_SAVED_PER_PHOTO),
    };
  });

  return {
    isEmpty: totalCount === 0,
    inProgress: inProgressCards,
    recent: recentRows,
  };
};

export default function DropsIndex() {
  const data = useLoaderData<typeof loader>();
  const { t } = useTranslation();
  const parent = useRouteLoaderData<typeof appLoader>("routes/app");
  const banner = parent?.skipTrialBanner ?? null;

  const skipTrial = useFetcher<typeof skipTrialAction>();
  const skipTrialData = skipTrial.data;
  useBillingRedirect(
    skipTrialData && "confirmationUrl" in skipTrialData
      ? skipTrialData.confirmationUrl
      : undefined,
  );

  const createDrop = useFetcher();
  const creatingDrop = createDrop.state !== "idle";
  const startNewDrop = () =>
    createDrop.submit(null, { method: "post", action: "/app/drops/new" });

  // Keep active-drop stages fresh while any are in progress. Pauses on a hidden
  // tab; no-ops entirely when there's nothing active to watch.
  useActivePoll(data.inProgress.length > 0, POLL_INTERVAL_MS);

  // Skip-trial upsell banner. Defined once and rendered in BOTH the empty and
  // populated branches — a merchant who already has Drops is still on the offer,
  // and showing it only on the empty state silently dropped that conversion
  // (issue #20). `banner` comes from the parent app loader; null = no offer.
  const skipTrialBanner =
    banner !== null ? (
      <s-banner tone="info">
        <s-stack direction="inline" gap="small-200">
          <s-paragraph>
            {t("billing.skipTrial.banner", {
              tier: banner.tier,
              price: banner.priceLabel,
            })}
          </s-paragraph>
          <skipTrial.Form method="post" action="/app/subscription/skip-trial">
            <s-button
              type="submit"
              variant="primary"
              loading={skipTrial.state !== "idle"}
            >
              {t("billing.skipTrial.cta")}
            </s-button>
          </skipTrial.Form>
        </s-stack>
      </s-banner>
    ) : null;

  // Empty account: the welcome hero is the single CTA — the header "New Drop"
  // button is suppressed so it doesn't compete (see #18 header comment).
  if (data.isEmpty) {
    return (
      <s-page heading={t("drops.header.title")}>
        {skipTrialBanner}

        {/* Empty-state hero — two-column grid: image left, content right,
          value-prop strip below. Unchanged composition from the placeholder
          view; it now lives behind the isEmpty branch. */}
        <s-section accessibilityLabel="Empty state section">
          <s-stack direction="block" gap="large">
            <s-grid
              gridTemplateColumns="380px 1fr"
              gap="large"
              alignItems="center"
            >
              <s-box maxInlineSize="380px">
                <s-image
                  src="https://res.cloudinary.com/mahmud-ajao/image/upload/v1780043794/Dropshelf_Empty_Drop_swz6wo.png"
                  alt="A cloud sorting apparel photos into neat grid variations"
                />
              </s-box>

              <s-stack direction="block" gap="base">
                <s-stack direction="block" gap="small-200">
                  <s-heading>{t("drops.empty.title")}</s-heading>
                  <s-paragraph>{t("drops.empty.value")}</s-paragraph>
                </s-stack>

                <s-stack direction="inline" gap="base">
                  <s-button href="/app/help" aria-label="Learn how it works">
                    {t("drops.empty.howItWorks")}
                  </s-button>
                  <s-button
                    variant="primary"
                    loading={creatingDrop}
                    onClick={startNewDrop}
                  >
                    {t("drops.empty.cta")}
                  </s-button>
                </s-stack>
              </s-stack>
            </s-grid>

            <s-divider />
            <s-stack direction="inline" gap="large" alignItems="center">
              <s-stack direction="inline" gap="small-100" alignItems="center">
                <s-icon type="wand" tone="info" />
                <s-text color="subdued">
                  {t("drops.empty.valueProps.bgRemoval")}
                </s-text>
              </s-stack>
              <s-stack direction="inline" gap="small-100" alignItems="center">
                <s-icon type="search" tone="info" />
                <s-text color="subdued">
                  {t("drops.empty.valueProps.matching")}
                </s-text>
              </s-stack>
              <s-stack direction="inline" gap="small-100" alignItems="center">
                <s-icon type="upload" tone="info" />
                <s-text color="subdued">
                  {t("drops.empty.valueProps.upload")}
                </s-text>
              </s-stack>
            </s-stack>
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  // Populated view: header "New Drop" CTA + in-progress cards + recent table.
  return (
    <s-page heading={t("drops.header.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        loading={creatingDrop}
        onClick={startNewDrop}
      >
        {t("drops.header.newDrop")}
      </s-button>

      {skipTrialBanner}

      {/* Two separated surfaces: the live "In progress" monitor and the static
        "Recent drops" log are different jobs, so each gets its own s-section
        (the idiomatic Admin card). Each renders only when it has rows — an empty
        section with a heading would read as broken. */}
      {data.inProgress.length > 0 && (
        <s-section
          heading={t("drops.list.inProgress", {
            count: data.inProgress.length,
          })}
        >
          <s-stack direction="block" gap="small-300">
            {sortActiveDrops(data.inProgress).map((drop) => (
              <ActiveDropRow key={drop.id} drop={drop} />
            ))}
          </s-stack>
        </s-section>
      )}

      {data.recent.length > 0 && (
        <s-section heading={t("drops.list.recent")}>
          <RecentDropsTable rows={data.recent} />
        </s-section>
      )}
    </s-page>
  );
}
