// PlanBillingSection — the Settings → Plan & Billing surface (issue #22).
//
// The commercial control panel: current plan + price, credit balance against
// the plan allotment, live overage panel, subscription status, the
// "Activate plan now" CTA (TRIAL only), Upgrade / Downgrade actions with
// confirmation modals, and the scheduled-downgrade banner with a cancel action.
//
// Polaris Web Components only (ADR 0005). Every money/credit number is passed in
// from the loader, which sources them ONLY from getPlan — this component never
// hard-codes a price, allotment, or rate.
//
// Per project memory polaris_layout_rules: action buttons live as bare
// <s-button> (each with its own fetcher loading state to block double-clicks);
// s-button-group only works inside slots, so the body uses s-stack. Upgrade
// escapes the iframe to the Shopify approval page via useBillingRedirect; the
// downgrade / cancel-downgrade actions are in-app DB writes (no redirect).

import { useCallback, useState } from "react";
import { useFetcher } from "react-router";
import { useTranslation } from "react-i18next";
import { useAppBridge } from "@shopify/app-bridge-react";

import { ProgressBar } from "../ProgressBar";
import { useBillingRedirect } from "../../hooks/useBillingRedirect";
import type { PlanTier } from "../../lib/pricing/types";
import type { SubscriptionStatus } from "@prisma/client";

// ── Loader contract ─────────────────────────────────────────────────────────

export interface PlanSummary {
  readonly tier: PlanTier;
  readonly monthlyPriceCents: number;
  readonly monthlyCreditAllotment: number;
  readonly overageRateCents: number;
}

export interface OverageSummary {
  readonly overagePhotos: number;
  readonly overageCostCents: number;
  readonly overageRateCents: number;
}

export interface PlanBillingLoaderData {
  readonly plan: PlanSummary;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly creditBalance: number;
  readonly currentPeriodEnd: string | null;
  readonly scheduledPlanTier: PlanTier | null;
  readonly scheduledPlan: PlanSummary | null;
  readonly overage: OverageSummary;
  readonly upgradeTiers: readonly PlanSummary[];
  readonly downgradeTiers: readonly PlanSummary[];
}

// ── Formatting (presentation only; no pricing math) ─────────────────────────

function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(0)}`;
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatRate(cents: number): string {
  return `${(cents / 100).toFixed(2)}`;
}

function formatDate(iso: string | null): string {
  if (iso === null) return "—";
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function planName(t: ReturnType<typeof useTranslation>["t"], tier: PlanTier): string {
  // Tier display names already exist under the plan-picker keys.
  return t(`onboarding.planPicker.tiers.${tier}.name`);
}

// Only TRIAL / ACTIVE / PAST_DUE ever render here — requireActiveSubscription
// bounces NONE/CANCELLED to onboarding/reactivate before Settings loads. Narrow
// to the three renderable states (PAST_DUE is reachable if status flips while
// the page is open); fall back to ACTIVE display defensively.
type RenderableStatus = "TRIAL" | "ACTIVE" | "PAST_DUE";

function renderableStatus(status: SubscriptionStatus): RenderableStatus {
  return status === "TRIAL" || status === "PAST_DUE" ? status : "ACTIVE";
}

function statusTone(status: RenderableStatus): "info" | "success" | "warning" {
  switch (status) {
    case "TRIAL":
      return "info";
    case "ACTIVE":
      return "success";
    case "PAST_DUE":
      return "warning";
  }
}

const UPGRADE_MODAL_ID = "plan-billing-upgrade-modal";
const DOWNGRADE_MODAL_ID = "plan-billing-downgrade-modal";

interface UpgradeFetcherData {
  readonly confirmationUrl?: string;
  readonly error?: string;
}

export function PlanBillingSection({ data }: { data: PlanBillingLoaderData }) {
  const { t } = useTranslation();
  const shopify = useAppBridge();

  // Each action owns its own fetcher so its button shows a scoped loader and
  // blocks double-clicks without spinning the others (polaris_layout_rules).
  const skipTrialFetcher = useFetcher();
  const upgradeFetcher = useFetcher<UpgradeFetcherData>();
  const downgradeFetcher = useFetcher();
  const cancelDowngradeFetcher = useFetcher();

  const [selectedUpgrade, setSelectedUpgrade] = useState<PlanSummary | null>(
    data.upgradeTiers[0] ?? null,
  );
  const [selectedDowngrade, setSelectedDowngrade] = useState<PlanSummary | null>(
    data.downgradeTiers[0] ?? null,
  );

  // Upgrade escapes the iframe to the Shopify approval (or cap-raise) page.
  useBillingRedirect(upgradeFetcher.data?.confirmationUrl);

  const skipTrialBusy = skipTrialFetcher.state !== "idle";
  const upgradeBusy = upgradeFetcher.state !== "idle";
  const downgradeBusy = downgradeFetcher.state !== "idle";
  const cancelBusy = cancelDowngradeFetcher.state !== "idle";

  const openUpgrade = useCallback(() => {
    shopify.modal.show(UPGRADE_MODAL_ID);
  }, [shopify]);
  const openDowngrade = useCallback(() => {
    shopify.modal.show(DOWNGRADE_MODAL_ID);
  }, [shopify]);

  const submitSkipTrial = useCallback(() => {
    if (skipTrialFetcher.state !== "idle") return;
    skipTrialFetcher.submit(null, {
      method: "post",
      action: "/app/subscription/skip-trial",
    });
  }, [skipTrialFetcher]);

  const submitUpgrade = useCallback(() => {
    if (selectedUpgrade === null || upgradeFetcher.state !== "idle") return;
    const body = new FormData();
    body.set("tier", selectedUpgrade.tier);
    upgradeFetcher.submit(body, {
      method: "post",
      action: "/app/subscription/upgrade",
    });
  }, [selectedUpgrade, upgradeFetcher]);

  const submitDowngrade = useCallback(() => {
    if (selectedDowngrade === null || downgradeFetcher.state !== "idle") return;
    const body = new FormData();
    body.set("tier", selectedDowngrade.tier);
    downgradeFetcher.submit(body, {
      method: "post",
      action: "/app/subscription/downgrade",
    });
  }, [selectedDowngrade, downgradeFetcher]);

  const submitCancelDowngrade = useCallback(() => {
    if (cancelDowngradeFetcher.state !== "idle") return;
    cancelDowngradeFetcher.submit(null, {
      method: "post",
      action: "/app/subscription/cancel-downgrade",
    });
  }, [cancelDowngradeFetcher]);

  const balancePct = data.plan.monthlyCreditAllotment;

  return (
    <s-stack direction="block" gap="large">
      {/* ── Current plan + status ─────────────────────────────────────── */}
      <s-stack direction="block" gap="small">
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-heading>{planName(t, data.plan.tier)}</s-heading>
          <s-badge tone={statusTone(renderableStatus(data.subscriptionStatus))}>
            {t(
              `settings.planBilling.status.${renderableStatus(
                data.subscriptionStatus,
              )}`,
            )}
          </s-badge>
        </s-stack>
        <s-text color="subdued">
          {formatDollars(data.plan.monthlyPriceCents)}
          {t("settings.planBilling.perMonth")}
        </s-text>
      </s-stack>

      {/* ── Scheduled-downgrade banner ────────────────────────────────── */}
      {data.scheduledPlan !== null && (
        <s-banner tone="info">
          <s-stack direction="block" gap="small">
            <s-text>
              {t("settings.planBilling.scheduledBanner", {
                plan: planName(t, data.scheduledPlan.tier),
                date: formatDate(data.currentPeriodEnd),
              })}
            </s-text>
            <s-button
              variant="secondary"
              loading={cancelBusy}
              onClick={submitCancelDowngrade}
            >
              {t("settings.planBilling.cancelDowngrade")}
            </s-button>
          </s-stack>
        </s-banner>
      )}

      {/* ── Credit balance ────────────────────────────────────────────── */}
      <s-stack direction="block" gap="small">
        <s-text>{t("settings.planBilling.creditsHeading")}</s-text>
        <ProgressBar
          value={data.creditBalance}
          max={balancePct}
          accessibilityLabel={t("settings.planBilling.creditsAvailable", {
            balance: data.creditBalance,
            allotment: data.plan.monthlyCreditAllotment,
          })}
        />
        <s-text color="subdued">
          {t("settings.planBilling.creditsAvailable", {
            balance: data.creditBalance,
            allotment: data.plan.monthlyCreditAllotment,
          })}
        </s-text>
        {data.currentPeriodEnd !== null && (
          <s-text color="subdued">
            {t("settings.planBilling.renewsOn", {
              date: formatDate(data.currentPeriodEnd),
            })}
          </s-text>
        )}
      </s-stack>

      {/* ── Live overage panel ────────────────────────────────────────── */}
      <s-stack direction="block" gap="small">
        <s-text>{t("settings.planBilling.overageHeading")}</s-text>
        {data.overage.overagePhotos === 0 ? (
          <s-text color="subdued">
            {t("settings.planBilling.overageNone")}
          </s-text>
        ) : (
          <s-stack direction="block" gap="small">
            <s-text>
              {t("settings.planBilling.overageSummary", {
                photos: data.overage.overagePhotos,
              })}
            </s-text>
            <s-text>
              {t("settings.planBilling.overageCost", {
                cost: formatCents(data.overage.overageCostCents),
              })}
            </s-text>
          </s-stack>
        )}
        <s-text color="subdued">
          {t("settings.planBilling.overageRate", {
            rate: formatRate(data.overage.overageRateCents),
          })}
        </s-text>
      </s-stack>

      {/* ── Actions ───────────────────────────────────────────────────── */}
      <s-stack direction="block" gap="small">
        {data.subscriptionStatus === "TRIAL" && (
          <s-stack direction="block" gap="small">
            <s-button
              variant="primary"
              loading={skipTrialBusy}
              onClick={submitSkipTrial}
            >
              {t("settings.planBilling.activateNow")}
            </s-button>
            <s-text color="subdued">
              {t("settings.planBilling.activateNowHelp")}
            </s-text>
          </s-stack>
        )}

        <s-stack direction="inline" gap="base">
          {data.upgradeTiers.length > 0 && (
            <s-button
              variant="secondary"
              loading={upgradeBusy}
              onClick={openUpgrade}
            >
              {t("settings.planBilling.upgrade")}
            </s-button>
          )}
          {data.downgradeTiers.length > 0 && data.scheduledPlan === null && (
            <s-button
              variant="secondary"
              loading={downgradeBusy}
              onClick={openDowngrade}
            >
              {t("settings.planBilling.downgrade")}
            </s-button>
          )}
        </s-stack>
      </s-stack>

      {/* ── Upgrade modal ─────────────────────────────────────────────── */}
      <s-modal
        id={UPGRADE_MODAL_ID}
        heading={t("settings.planBilling.changePlanHeading")}
      >
        <s-stack direction="block" gap="base">
          {data.upgradeTiers.map((p) => (
            <s-button
              key={p.tier}
              variant={selectedUpgrade?.tier === p.tier ? "primary" : "secondary"}
              onClick={() => setSelectedUpgrade(p)}
            >
              {`${planName(t, p.tier)} — ${formatDollars(p.monthlyPriceCents)}${t(
                "settings.planBilling.perMonth",
              )}`}
            </s-button>
          ))}
          {selectedUpgrade !== null && (
            <s-paragraph>
              {t("settings.planBilling.upgradeConfirmBody", {
                credits:
                  selectedUpgrade.monthlyCreditAllotment -
                  data.plan.monthlyCreditAllotment,
              })}
            </s-paragraph>
          )}
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={upgradeBusy}
          commandFor={UPGRADE_MODAL_ID}
          command="--hide"
          onClick={submitUpgrade}
        >
          {t("settings.planBilling.confirmUpgrade")}
        </s-button>
        <s-button
          slot="secondary-actions"
          variant="secondary"
          commandFor={UPGRADE_MODAL_ID}
          command="--hide"
        >
          {t("settings.planBilling.cancel")}
        </s-button>
      </s-modal>

      {/* ── Downgrade modal ───────────────────────────────────────────── */}
      <s-modal
        id={DOWNGRADE_MODAL_ID}
        heading={t("settings.planBilling.changePlanHeading")}
      >
        <s-stack direction="block" gap="base">
          {data.downgradeTiers.map((p) => (
            <s-button
              key={p.tier}
              variant={
                selectedDowngrade?.tier === p.tier ? "primary" : "secondary"
              }
              onClick={() => setSelectedDowngrade(p)}
            >
              {`${planName(t, p.tier)} — ${formatDollars(p.monthlyPriceCents)}${t(
                "settings.planBilling.perMonth",
              )}`}
            </s-button>
          ))}
          {selectedDowngrade !== null && (
            <s-paragraph>
              {t("settings.planBilling.downgradeConfirmBody", {
                plan: planName(t, selectedDowngrade.tier),
                date: formatDate(data.currentPeriodEnd),
              })}
            </s-paragraph>
          )}
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={downgradeBusy}
          commandFor={DOWNGRADE_MODAL_ID}
          command="--hide"
          onClick={submitDowngrade}
        >
          {t("settings.planBilling.confirmDowngrade")}
        </s-button>
        <s-button
          slot="secondary-actions"
          variant="secondary"
          commandFor={DOWNGRADE_MODAL_ID}
          command="--hide"
        >
          {t("settings.planBilling.cancel")}
        </s-button>
      </s-modal>
    </s-stack>
  );
}
