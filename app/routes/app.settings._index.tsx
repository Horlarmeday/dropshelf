// /app/settings — Settings page. Issue #21 builds the Brand Canvas section.
//
// Auth: the parent layout (`app/routes/app.tsx`) is the shell boundary, but
// this loader/action re-call `authenticate.admin` to resolve the shop —
// mirroring app.drops._index and the wizard step loaders (scope/upload/
// processing all re-auth for the same reason). A child loader that needs
// shop-scoped data has no other way to get `session.shop`; the parent boundary
// is about the embedded-app shell, not about forbidding shop resolution. (The
// previous placeholder loader returned `null` and so re-auth was unnecessary —
// that's the only reason the old header said otherwise.)
//
// Brand Canvas owns three responsibilities here:
//   - Loader: resolve the shop's current canvas config (hex or texture), sign
//     the texture URL if set, and sign a sample-subject URL for the live
//     preview (the shop's most recent processed asset, else a bundled
//     illustration). Default → #ffffff solid when both fields are null.
//   - Action: parse the multipart form, branch hex vs texture, delegate to
//     `saveBrandCanvas` (validation + mutual exclusion + audit), and return
//     success / typed-error data the component reads off the fetcher.
//   - Component: mutually-exclusive Solid color / Texture controls, a live
//     preview, and the App Bridge contextual Save Bar on dirty state.
//
// Plan & Billing and Color Library remain placeholders (separate issues).

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useTranslation } from "react-i18next";
import { SaveBar } from "@shopify/app-bridge-react";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { putObject, signGet, SUPPORTED_MIME_TYPES } from "../lib/r2/storage";
import { getPlan } from "../lib/pricing/plans";
import type { PlanConfig, PlanTier } from "../lib/pricing/types";
import { computeOveragePanel } from "../lib/shopify-billing";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import { PlanBillingSection } from "../components/settings/PlanBillingSection";
import type {
  PlanBillingLoaderData,
} from "../components/settings/PlanBillingSection";
// Client-safe canvas constants/types (no node: deps) — used by the component.
// MUST come from the `.shared` module, not `brandCanvas.ts`, which imports
// `node:crypto` and would break the client bundle (the route module fails to
// load on client-side navigation with "node:crypto externalized").
import {
  DEFAULT_BRAND_CANVAS_HEX,
  MAX_BRAND_CANVAS_BYTES,
  resolveBrandCanvasState,
  type BrandCanvasErrorCode,
  type BrandCanvasKind,
} from "../lib/settings/brandCanvas.shared";
// NOTE: the server-only save logic (`saveBrandCanvas` + `BrandCanvasValidationError`,
// which import `node:crypto`) is loaded LAZILY inside the action via dynamic
// `import()`, never at module top level. A top-level import isn't reliably
// stripped from the client bundle by React Router's server-code elimination —
// the same trap app.drops.new.scope.tsx documents for `clientForShop`. The
// dynamic import keeps `node:crypto` out of the browser graph entirely.

// A representative transparent-apparel cutout used by the live preview when the
// shop has no processed asset yet. Hosted on the same project-owned Cloudinary
// account the empty-state illustrations use (app.drops._index / scope). Not a
// throwaway fake — a committed, brand-owned asset; the loader prefers the
// merchant's own most-recent processed cutout when one exists.
const SAMPLE_SUBJECT_FALLBACK_URL =
  "https://res.cloudinary.com/mahmud-ajao/image/upload/v1780045497/Product_Empty_Drop_samrcx.png";

function staffIdFromSession(session: {
  onlineAccessInfo?: { associated_user?: { id?: number | string } };
}): string | null {
  const userId = session.onlineAccessInfo?.associated_user?.id;
  if (userId === undefined || userId === null) {
    return null;
  }
  return String(userId);
}

interface BrandCanvasLoaderData {
  readonly kind: BrandCanvasKind;
  readonly hex: string;
  readonly textureUrl: string | null;
  readonly sampleSubjectUrl: string;
}

interface SettingsLoaderData {
  readonly brandCanvas: BrandCanvasLoaderData;
  readonly planBilling: PlanBillingLoaderData;
}

// All money/credit numbers come from getPlan — the loader never copies a literal.
function planSummary(tier: PlanTier): PlanBillingLoaderData["plan"] {
  const plan: PlanConfig = getPlan(tier);
  return {
    tier: plan.tier,
    monthlyPriceCents: plan.monthlyPriceCents,
    monthlyCreditAllotment: plan.monthlyCreditAllotment,
    overageRateCents: plan.overageRateCents,
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const shop = await db.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: {
      id: true,
      brandCanvasHex: true,
      brandCanvasR2Key: true,
      planTier: true,
      subscriptionStatus: true,
      creditBalanceCache: true,
      currentPeriodEnd: true,
      scheduledPlanTier: true,
    },
  });

  const state = resolveBrandCanvasState(shop);

  const textureUrl =
    state.r2Key !== null ? await signGet(state.r2Key, { ttlSeconds: 3600 }) : null;

  // Prefer the shop's own most-recent processed cutout so the preview reflects
  // their real photos; fall back to the bundled illustration otherwise.
  const recentProcessed = await db.asset.findFirst({
    where: { drop: { shopId: shop.id }, r2KeyProcessed: { not: null } },
    orderBy: { updatedAt: "desc" },
    select: { r2KeyProcessed: true },
  });
  const sampleSubjectUrl =
    recentProcessed?.r2KeyProcessed != null
      ? await signGet(recentProcessed.r2KeyProcessed, { ttlSeconds: 3600 })
      : SAMPLE_SUBJECT_FALLBACK_URL;

  // ── Plan & Billing ──────────────────────────────────────────────────────
  // The guard (requireActiveSubscription) only lets TRIAL/ACTIVE shops reach
  // /app/*, so planTier is non-null here in practice; default to STARTER
  // defensively so a half-provisioned shop still renders rather than throwing.
  const tier: PlanTier = shop.planTier ?? "STARTER";
  const ledger = new PrismaCreditTransactionRepository(db);
  const overage = await computeOveragePanel({ shopId: shop.id, tier, ledger });

  const planBilling: PlanBillingLoaderData = {
    plan: planSummary(tier),
    subscriptionStatus: shop.subscriptionStatus,
    creditBalance: shop.creditBalanceCache,
    currentPeriodEnd: shop.currentPeriodEnd?.toISOString() ?? null,
    scheduledPlanTier: shop.scheduledPlanTier,
    scheduledPlan:
      shop.scheduledPlanTier !== null
        ? planSummary(shop.scheduledPlanTier)
        : null,
    overage,
    upgradeTiers: UPGRADE_DOWNGRADE_TIERS.filter(
      (t) => getPlan(t).monthlyCreditAllotment > getPlan(tier).monthlyCreditAllotment,
    ).map(planSummary),
    downgradeTiers: UPGRADE_DOWNGRADE_TIERS.filter(
      (t) => getPlan(t).monthlyCreditAllotment < getPlan(tier).monthlyCreditAllotment,
    ).map(planSummary),
  };

  const data: SettingsLoaderData = {
    brandCanvas: {
      kind: state.kind,
      hex: state.hex,
      textureUrl,
      sampleSubjectUrl,
    },
    planBilling,
  };
  return data;
};

const UPGRADE_DOWNGRADE_TIERS: readonly PlanTier[] = [
  "STARTER",
  "GROWTH",
  "SCALE",
];

interface BrandCanvasActionData {
  readonly ok?: true;
  readonly kind?: BrandCanvasKind;
  readonly hex?: string;
  readonly textureUrl?: string | null;
  readonly errorCode?: BrandCanvasErrorCode;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const shop = await db.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });

  // Reject an oversized body BEFORE `request.formData()` buffers the whole
  // multipart payload into memory. The 5 MB cap in `saveBrandCanvas` is the
  // authoritative gate on the texture bytes; this Content-Length pre-check is a
  // cheap guard so a client can't force buffering of an arbitrarily large body
  // just to be rejected after the fact. The slack (cap + 1 MB) covers multipart
  // boundary/field overhead so a legitimate ~5 MB texture is never spuriously
  // rejected here — the exact byte cap still runs in the module.
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BRAND_CANVAS_BYTES + 1024 * 1024) {
    return { errorCode: "texture_too_large" as const } satisfies BrandCanvasActionData;
  }

  const form = await request.formData();
  const kind = form.get("kind");

  // Lazy server-only import (keeps node:crypto out of the client bundle).
  const { saveBrandCanvas, BrandCanvasValidationError } = await import(
    "../lib/settings/brandCanvas"
  );

  try {
    if (kind === "hex") {
      const hex = form.get("hex");
      const result = await saveBrandCanvas(
        shop.id,
        { kind: "hex", hex: typeof hex === "string" ? hex : "" },
        {
          db,
          putObject,
          staffId: staffIdFromSession(
            session as Parameters<typeof staffIdFromSession>[0],
          ),
        },
      );
      return {
        ok: true as const,
        kind: result.state.kind,
        hex: result.state.hex,
        textureUrl: null,
      } satisfies BrandCanvasActionData;
    }

    if (kind === "texture") {
      const file = form.get("texture");
      if (!(file instanceof File)) {
        return {
          errorCode: "missing_texture" as const,
        } satisfies BrandCanvasActionData;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await saveBrandCanvas(
        shop.id,
        { kind: "texture", bytes, contentType: file.type },
        {
          db,
          putObject,
          staffId: staffIdFromSession(
            session as Parameters<typeof staffIdFromSession>[0],
          ),
        },
      );
      const textureUrl =
        result.state.r2Key !== null
          ? await signGet(result.state.r2Key, { ttlSeconds: 3600 })
          : null;
      return {
        ok: true as const,
        kind: result.state.kind,
        hex: result.state.hex,
        textureUrl,
      } satisfies BrandCanvasActionData;
    }

    return { errorCode: "invalid_kind" as const } satisfies BrandCanvasActionData;
  } catch (err) {
    if (err instanceof BrandCanvasValidationError) {
      return { errorCode: err.code } satisfies BrandCanvasActionData;
    }
    throw err;
  }
};

const SAVE_BAR_ID = "brand-canvas-save-bar";
const ACCEPT_ATTR = SUPPORTED_MIME_TYPES.join(",");

// Polaris Web Components surface their value/files/values on the event's
// `currentTarget` (the custom element), which the DOM types as a bare
// `EventTarget`. These readers narrow that to the specific shape each control
// exposes WITHOUT an `as unknown as X` double-cast (AC: zero `as unknown as`):
// `EventTarget` has no index signature, so a single `as` to a record of unknown
// is a legal widening, and we read the field back with a runtime type guard.
function readCurrentTarget(e: Event): Record<string, unknown> {
  return (e.currentTarget ?? {}) as Record<string, unknown>;
}

function readStringProp(e: Event, prop: string): string {
  const value = readCurrentTarget(e)[prop];
  return typeof value === "string" ? value : "";
}

function readFilesProp(e: Event): File[] {
  const value = readCurrentTarget(e).files;
  return Array.isArray(value) ? (value.filter((f): f is File => f instanceof File)) : [];
}

function readValuesProp(e: Event): string[] {
  const value = readCurrentTarget(e).values;
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export default function SettingsIndex() {
  const { t } = useTranslation();
  const data = useLoaderData<typeof loader>() as SettingsLoaderData;

  return (
    <s-page heading={t("settings.title")}>
      <s-section heading={t("settings.brandCanvas.heading")}>
        <BrandCanvasSection data={data.brandCanvas} />
      </s-section>

      <s-section heading={t("settings.planBilling.heading")}>
        <PlanBillingSection data={data.planBilling} />
      </s-section>

      <s-section heading={t("settings.colorLibrary.heading")}>
        <s-paragraph>{t("settings.colorLibrary.placeholder")}</s-paragraph>
      </s-section>
    </s-page>
  );
}

interface BrandCanvasSectionProps {
  readonly data: BrandCanvasLoaderData;
}

function BrandCanvasSection({ data }: BrandCanvasSectionProps) {
  const { t } = useTranslation();
  const fetcher = useFetcher<BrandCanvasActionData>();
  const saving = fetcher.state !== "idle";

  // The persisted baseline. Updated to the loader value on mount and to the
  // action result after a successful save, so "dirty" is measured against
  // what's actually in the DB.
  const [persisted, setPersisted] = useState({
    kind: data.kind,
    hex: data.hex,
    textureUrl: data.textureUrl,
  });

  // Working (unsaved) state.
  const [kind, setKind] = useState<BrandCanvasKind>(data.kind);
  const [hex, setHex] = useState(data.hex);
  const [textureFile, setTextureFile] = useState<File | null>(null);
  // Object URL for previewing a freshly-picked (unsaved) texture.
  const [texturePreviewUrl, setTexturePreviewUrl] = useState<string | null>(null);
  // Client-side reject feedback, mirrored from the server codes so the message
  // is identical whether a bad file is caught by the WC's `accept` filter
  // (drag-drop / picker) or by the server gate (crafted POST). A fresh client
  // reject takes precedence over the last submit's server error.
  const [clientError, setClientError] = useState<BrandCanvasErrorCode | null>(null);

  useEffect(() => {
    return () => {
      if (texturePreviewUrl !== null) URL.revokeObjectURL(texturePreviewUrl);
    };
  }, [texturePreviewUrl]);

  // After a successful save: adopt the result as the new baseline and reset the
  // working copy. The Save Bar's `open` derives from dirtiness, so it closes.
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.ok === true) {
      const next = {
        kind: fetcher.data.kind ?? "hex",
        hex: fetcher.data.hex ?? DEFAULT_BRAND_CANVAS_HEX,
        textureUrl: fetcher.data.textureUrl ?? null,
      };
      setPersisted(next);
      setKind(next.kind);
      setHex(next.hex);
      setTextureFile(null);
      setClientError(null);
      setTexturePreviewUrl((prev) => {
        if (prev !== null) URL.revokeObjectURL(prev);
        return null;
      });
    }
  }, [fetcher.state, fetcher.data]);

  const dirty = useMemo(() => {
    if (kind !== persisted.kind) return true;
    if (kind === "hex") return hex.toLowerCase() !== persisted.hex.toLowerCase();
    // texture: dirty only once a new file is staged.
    return textureFile !== null;
  }, [kind, hex, textureFile, persisted]);

  const serverError = fetcher.data?.ok ? undefined : fetcher.data?.errorCode;
  const errorCode = clientError ?? serverError;

  const handleHexChange = useCallback((e: Event) => {
    setHex(readStringProp(e, "value"));
  }, []);

  const handleKindChange = useCallback((next: BrandCanvasKind) => {
    setKind(next);
    setClientError(null);
  }, []);

  const stageTexture = useCallback((file: File) => {
    setClientError(null);
    setTextureFile(file);
    setTexturePreviewUrl((prev) => {
      if (prev !== null) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
  }, []);

  const handleDropZone = useCallback(
    (e: Event) => {
      const file = readFilesProp(e)[0];
      if (file !== undefined) stageTexture(file);
    },
    [stageTexture],
  );

  // s-drop-zone fires `droprejected` when a dragged/selected file fails the
  // `accept` filter — without this the file is silently dropped and the
  // merchant sees nothing. Surface the same "unsupported type" message the
  // server would return so the rejection is always visible.
  const handleDropRejected = useCallback(() => {
    setClientError("unsupported_mime");
  }, []);

  const submit = useCallback(() => {
    // Double-submit guard in JS, not just on the Save Bar button: a known App
    // Bridge limitation is that `disabled`/`loading` on `ui-save-bar` child
    // buttons can be inert, so a rapid double-click could otherwise fire two
    // POSTs. Bail if a submit is already in flight.
    if (fetcher.state !== "idle") return;
    setClientError(null);
    const body = new FormData();
    body.set("kind", kind);
    if (kind === "hex") {
      body.set("hex", hex);
    } else if (textureFile !== null) {
      body.set("texture", textureFile);
    }
    fetcher.submit(body, {
      method: "post",
      action: "/app/settings",
      encType: "multipart/form-data",
    });
  }, [fetcher, kind, hex, textureFile]);

  const discard = useCallback(() => {
    setKind(persisted.kind);
    setHex(persisted.hex);
    setTextureFile(null);
    setClientError(null);
    setTexturePreviewUrl((prev) => {
      if (prev !== null) URL.revokeObjectURL(prev);
      return null;
    });
  }, [persisted]);

  // The preview canvas background: the working hex, or the working/persisted
  // texture image. Falls back to the persisted texture when no new file staged.
  const previewTextureUrl = texturePreviewUrl ?? persisted.textureUrl;

  const canSaveTexture = kind === "texture" && textureFile !== null;
  const canSave = kind === "hex" || canSaveTexture;

  return (
    <s-stack direction="block" gap="large">
      {/* App Bridge contextual Save Bar. `ui-save-bar` takes native <button>
        children: the primary (variant="primary") saves, the other discards.
        `loading` is a string-presence attribute on the ui-save-bar button —
        set it to "" while the fetcher is in flight to block double-submits. */}
      <SaveBar id={SAVE_BAR_ID} open={dirty}>
        <button
          variant="primary"
          onClick={submit}
          disabled={saving || !canSave}
          {...(saving ? { loading: "" } : {})}
        >
          {t("settings.brandCanvas.save")}
        </button>
        <button onClick={discard} disabled={saving}>
          {t("settings.brandCanvas.discard")}
        </button>
      </SaveBar>

      <s-paragraph>{t("settings.brandCanvas.intro")}</s-paragraph>

      <s-grid gridTemplateColumns="1fr 1fr" gap="large">
        {/* Controls column */}
        <s-stack direction="block" gap="base">
          <s-choice-list
            name="brand-canvas-kind"
            values={[kind]}
            onChange={(e: Event) => {
              const next = readValuesProp(e)[0];
              if (next === "hex" || next === "texture") handleKindChange(next);
            }}
          >
            <s-choice value="hex">{t("settings.brandCanvas.solidColor")}</s-choice>
            <s-choice value="texture">{t("settings.brandCanvas.texture")}</s-choice>
          </s-choice-list>

          {kind === "hex" ? (
            <s-color-field
              label={t("settings.brandCanvas.hexLabel")}
              value={hex}
              onChange={handleHexChange}
              onInput={handleHexChange}
              error={errorCode === "invalid_hex" ? t("settings.brandCanvas.invalidHex") : undefined}
            />
          ) : (
            <s-stack direction="block" gap="small">
              <s-drop-zone
                label={t("settings.brandCanvas.textureLabel")}
                accept={ACCEPT_ATTR}
                onChange={handleDropZone}
                onDropRejected={handleDropRejected}
              />
              <s-text tone="neutral">
                {t("settings.brandCanvas.textureHelp", {
                  maxMb: Math.round(MAX_BRAND_CANVAS_BYTES / (1024 * 1024)),
                })}
              </s-text>
              {textureFile !== null ? (
                <s-text>{textureFile.name}</s-text>
              ) : null}
              {errorCode === "texture_too_large" ? (
                <s-text tone="critical">
                  {t("settings.brandCanvas.textureTooLarge", {
                    maxMb: Math.round(MAX_BRAND_CANVAS_BYTES / (1024 * 1024)),
                  })}
                </s-text>
              ) : null}
              {errorCode === "unsupported_mime" ? (
                <s-text tone="critical">{t("settings.brandCanvas.unsupportedMime")}</s-text>
              ) : null}
            </s-stack>
          )}
        </s-stack>

        {/* Live preview column */}
        <s-stack direction="block" gap="small">
          <s-text tone="neutral">{t("settings.brandCanvas.previewCaption")}</s-text>
          {/* Plain <div> for the canvas swatch: no Polaris token can paint an
            arbitrary merchant hex / texture, and `s-box` has no `style` slot.
            Inline style on a <div> is the established escape hatch here
            (mirrors ProgressBar / review.tsx). */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              minHeight: "220px",
              borderRadius: "8px",
              border: "1px solid rgba(0,0,0,0.1)",
              ...(kind === "texture" && previewTextureUrl !== null
                ? {
                    backgroundImage: `url(${previewTextureUrl})`,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                  }
                : { background: kind === "hex" ? hex : DEFAULT_BRAND_CANVAS_HEX }),
            }}
          >
            <s-box maxInlineSize="160px">
              <s-image
                src={data.sampleSubjectUrl}
                alt={t("settings.brandCanvas.previewAlt")}
                aspectRatio="1/1"
              />
            </s-box>
          </div>
        </s-stack>
      </s-grid>
    </s-stack>
  );
}
