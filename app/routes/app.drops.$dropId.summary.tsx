// /app/drops/:dropId/summary — the Post-Drop Summary screen (issue #20).
//
// The "wow moment" that closes the wizard loop. One card shows what DropShelf
// delivered for the Drop: photos processed, variants bound, products updated,
// credits used, estimated time saved, alt texts generated, and Review Queue
// corrections — plus a "View Products in Shopify Admin" deep link.
//
// Loader: authenticate.admin → requireActiveSubscription → load Drop by
// params.dropId, confirm shop ownership (404 otherwise). State-routing mirrors
// processing.tsx / review.tsx: if the Drop isn't COMPLETED/ARCHIVED, redirect
// to the right wizard step via routeForDrop (a merchant hitting /summary on a
// still-processing Drop bounces back). Then aggregate the summary and build the
// admin link.
//
// Credits used is sourced from the Credit Ledger (BG_REMOVAL_DEBIT debits),
// per CONTEXT.md §Post-Drop Summary + ADR 0001 — NOT Asset.costCents. (The
// issue's TDD plan wording says costCents; that conflicts with CONTEXT/ADR and
// is flagged in the PR. The ledger is the credit source of truth.)
//
// Polaris Web Components only (ADR 0005). i18n via react-i18next.

import type { LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import {
  aggregateDropSummary,
  computeDropSummary,
  formatHoursSaved,
  routeForDrop,
} from "../lib/drops";
import { buildAdminProductsUrl } from "../lib/shopify/adminUrl";
import { DropWizardHeader } from "../components/DropWizardHeader";
import type { DropState } from "@prisma/client";
import type { DropSummary } from "../lib/drops";

interface SummaryLoaderData {
  readonly dropId: string;
  readonly dropState: DropState;
  readonly summary: DropSummary;
  readonly hoursSaved: string;
  readonly adminProductsUrl: string;
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const { shop } = await requireActiveSubscription({
    shopDomain: session.shop,
    db,
  });

  const dropId = params.dropId;
  if (!dropId) {
    throw new Response("missing_drop_id", { status: 400 });
  }

  const drop = await db.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true, state: true, scopedProductIds: true },
  });
  if (!drop) {
    throw new Response("drop_not_found", { status: 404 });
  }

  // State-routing: the summary is only meaningful for a finished Drop. Anything
  // earlier bounces to the wizard step it belongs on (routeForDrop is the same
  // source of truth the home view's "Open Drop" uses, so no double-redirect).
  if (drop.state !== "COMPLETED" && drop.state !== "ARCHIVED") {
    const hasPendingReview =
      (await db.binding.count({
        where: { dropId: drop.id, reviewState: "PENDING_REVIEW" },
      })) > 0;
    return redirect(routeForDrop(drop.state, drop.id, hasPendingReview));
  }

  const summary = computeDropSummary(await aggregateDropSummary(db, drop.id));

  const payload: SummaryLoaderData = {
    dropId: drop.id,
    dropState: drop.state,
    summary,
    hoursSaved: formatHoursSaved(summary.timeSavedMinutes),
    adminProductsUrl: buildAdminProductsUrl(
      shop.shopifyDomain,
      drop.scopedProductIds,
    ),
  };
  return payload;
};

// One summary metric — a big number with its label, in a bordered cell.
function SummaryStat({ value, label }: { value: string; label: string }) {
  return (
    <s-box padding="base" borderWidth="base" borderRadius="base">
      <s-stack direction="block" gap="small-200">
        <s-text type="strong">{value}</s-text>
        <s-text color="subdued">{label}</s-text>
      </s-stack>
    </s-box>
  );
}

export default function SummaryPage() {
  const data = useLoaderData<typeof loader>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const s = data.summary;

  return (
    <s-page heading={s.dropName || t("drops.list.untitled")}>
      <DropWizardHeader
        currentStep="summary"
        dropId={data.dropId}
        dropState={data.dropState}
      />

      <s-section>
        <s-stack direction="block" gap="large">
          <s-text color="subdued">{t("drops.summary.subheading")}</s-text>

          <s-box padding="large" borderWidth="base" borderRadius="base">
            <s-stack direction="block" gap="large">
              {/* The seven delivered metrics, laid out in a responsive grid.
                The eighth summary field — the Drop name — is the page heading. */}
              <s-grid gridTemplateColumns="1fr 1fr 1fr 1fr" gap="base">
                <SummaryStat
                  value={String(s.photosProcessed)}
                  label={t("drops.summary.photosProcessed")}
                />
                <SummaryStat
                  value={String(s.variantsBound)}
                  label={t("drops.summary.variantsBound")}
                />
                <SummaryStat
                  value={String(s.productsUpdated)}
                  label={t("drops.summary.productsUpdated")}
                />
                <SummaryStat
                  value={String(s.creditsUsed)}
                  label={t("drops.summary.creditsUsed")}
                />
                <SummaryStat
                  value={data.hoursSaved}
                  label={t("drops.summary.timeSaved")}
                />
                <SummaryStat
                  value={String(s.altTextsGenerated)}
                  label={t("drops.summary.altTexts")}
                />
                <SummaryStat
                  value={String(s.corrections)}
                  label={t("drops.summary.corrections")}
                />
              </s-grid>

              {/* Admin deep link — opens the TOP frame (App Bridge intercepts
                target="_top"); a plain in-iframe link would be X-Frame blocked. */}
              <s-stack direction="inline" gap="base">
                <s-button
                  variant="primary"
                  href={data.adminProductsUrl}
                  target="_top"
                >
                  {t("drops.summary.viewInAdmin")}
                </s-button>
              </s-stack>
            </s-stack>
          </s-box>

          {/* The wizard is done — return home or start the next Drop. */}
          <s-stack direction="inline" gap="base" justifyContent="end">
            <s-button onClick={() => navigate("/app/drops")}>
              {t("drops.summary.backToDrops")}
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}
