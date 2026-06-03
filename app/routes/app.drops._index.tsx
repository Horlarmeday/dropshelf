// /app/drops — the Drops list home view (issue #20). Also rendered at /app
// (app._index.tsx re-exports this loader + component).
//
// Three sections per docs/wireframes.md §1:
//   • Title bar with a "New Drop" primary-action button (shown only when the
//     shop has at least one Drop — the empty state owns the single CTA).
//   • "In progress" — a 2-col grid of cards for SCOPED/UPLOADING/PROCESSING
//     Drops (progress bar, state badge, "Needs review" badge, "Open Drop →").
//     Hidden when there are none (no placeholder).
//   • "Recent drops" — an s-table of COMPLETED/ARCHIVED Drops.
//   • Empty state (no Drops ever) — illustration + value statement + "Run your
//     first Drop" + "How DropShelf works →". The skip-trial banner folds in here.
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
  findHomeDrops,
  formatHoursSaved,
  MINUTES_SAVED_PER_PHOTO,
  routeForDrop,
} from "../lib/drops";
import { useBillingRedirect } from "../hooks/useBillingRedirect";
import { ProgressBar } from "../components/ProgressBar";
import type { DropState } from "@prisma/client";
import type { action as skipTrialAction } from "./app.subscription.skip-trial";
import type { loader as appLoader } from "./app";

// Recent-drops cap. MVP has no historical dashboards / pagination
// (CONTEXT.md §Post-Drop Summary). 50 is generous — a merchant runs a handful
// of Drops a month — and bounds the query without a paging UI.
const RECENT_LIMIT = 50;

interface InProgressCard {
  readonly id: string;
  readonly name: string;
  readonly state: DropState;
  readonly needsReview: boolean;
  readonly route: string;
  readonly processed: number;
  readonly total: number;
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
  const [needingReview, assetCounts, photoCounts] = await Promise.all([
    findDropsNeedingReview(db, inProgressIds),
    findDropAssetCounts(db, inProgressIds),
    findDropPhotoCounts(db, recentIds),
  ]);

  const inProgressCards: InProgressCard[] = inProgress.map((d) => {
    const needsReview = needingReview.has(d.id);
    const counts = assetCounts.get(d.id) ?? { total: 0, processed: 0 };
    return {
      id: d.id,
      name: d.name ?? "",
      state: d.state,
      needsReview,
      route: routeForDrop(d.state, d.id, needsReview),
      processed: counts.processed,
      total: counts.total,
    };
  });

  const recentRows: RecentRow[] = recent.map((d) => {
    const photoCount = photoCounts.get(d.id) ?? 0;
    return {
      id: d.id,
      name: d.name ?? "",
      state: d.state,
      completedAtIso: d.completedAt ? d.completedAt.toISOString() : null,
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

// Absolute past-month date (e.g. "May 12") per docs/microcopy.md §Date/time.
function formatDate(iso: string | null): string {
  if (iso === null) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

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

  // Empty account: the welcome hero is the single CTA — the header "New Drop"
  // button is suppressed so it doesn't compete (see #18 header comment).
  if (data.isEmpty) {
    return (
      <s-page heading={t("drops.header.title")}>
        {banner !== null ? (
          <s-banner tone="info">
            <s-stack direction="inline" gap="small-200">
              <s-paragraph>
                {t("billing.skipTrial.banner", {
                  tier: banner.tier,
                  price: banner.priceLabel,
                })}
              </s-paragraph>
              <skipTrial.Form
                method="post"
                action="/app/subscription/skip-trial"
              >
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
        ) : null}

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

      <s-section>
        <s-stack direction="block" gap="large">
          {/* In-progress section — hidden entirely when empty (no placeholder
            card per the wireframe). */}
          {data.inProgress.length > 0 && (
            <s-stack direction="block" gap="base">
              <s-heading>
                {t("drops.list.inProgress", {
                  count: data.inProgress.length,
                })}
              </s-heading>
              <s-grid
                gridTemplateColumns="1fr 1fr"
                gap="base"
              >
                {data.inProgress.map((drop) => (
                  <InProgressDropCard key={drop.id} drop={drop} />
                ))}
              </s-grid>
            </s-stack>
          )}

          {/* Recent drops table. */}
          {data.recent.length > 0 && (
            <s-stack direction="block" gap="base">
              <s-heading>{t("drops.list.recent")}</s-heading>
              <s-table>
                <s-table-header-row>
                  <s-table-header>{t("drops.list.colName")}</s-table-header>
                  <s-table-header>{t("drops.list.colDate")}</s-table-header>
                  <s-table-header>{t("drops.list.colPhotos")}</s-table-header>
                  <s-table-header>{t("drops.list.colStatus")}</s-table-header>
                  <s-table-header>
                    {t("drops.list.colTimeSaved")}
                  </s-table-header>
                </s-table-header-row>
                {data.recent.map((row) => (
                  <s-table-row key={row.id}>
                    {/* s-table-row has no href prop — the link lives in the
                      Name cell so the row is still navigable to /summary. */}
                    <s-table-cell>
                      <s-link href={`/app/drops/${row.id}/summary`}>
                        {row.name || t("drops.list.untitled")}
                      </s-link>
                    </s-table-cell>
                    <s-table-cell>{formatDate(row.completedAtIso)}</s-table-cell>
                    <s-table-cell>{row.photoCount}</s-table-cell>
                    <s-table-cell>
                      <s-badge
                        tone={row.state === "COMPLETED" ? "success" : undefined}
                      >
                        {t(`drops.list.state.${row.state}`)}
                      </s-badge>
                    </s-table-cell>
                    <s-table-cell>{row.hoursSaved}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table>
            </s-stack>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

function InProgressDropCard({ drop }: { drop: InProgressCard }) {
  const { t } = useTranslation();
  const stateLabel = t(`drops.list.state.${drop.state}`);

  return (
    <s-box padding="large" borderWidth="base" borderRadius="base">
      <s-stack direction="block" gap="base">
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-heading>{drop.name || t("drops.list.untitled")}</s-heading>
          {drop.needsReview && (
            <s-badge tone="caution">{t("drops.list.needsReview")}</s-badge>
          )}
        </s-stack>

        <ProgressBar
          value={drop.processed}
          max={drop.total}
          accessibilityLabel={t("drops.list.progressLabel", {
            processed: drop.processed,
            total: drop.total,
          })}
        />

        <s-stack direction="inline" gap="small-100" alignItems="center">
          <s-badge>{stateLabel}</s-badge>
          <s-text color="subdued">
            {t("drops.list.photoProgress", {
              processed: drop.processed,
              total: drop.total,
            })}
          </s-text>
        </s-stack>

        <s-button href={drop.route}>{t("drops.list.openDrop")}</s-button>
      </s-stack>
    </s-box>
  );
}
