// /app/drops/new/scope — the Drop Scope picker.
//
// Loader: returns the draft drop, the list of already-scoped products
// (empty for a fresh DRAFT), the color references for those products,
// and an isLocked flag derived from the drop's state. A foreign-shop
// dropId returns 404 (not 403) to avoid leaking the existence of other
// shops' drops — documented decision.
//
// Action: receives `productGids: string[]` (JSON-encoded form field) from
// the App Bridge Resource Picker, calls `lockScope`, and 302s to the
// upload step. Conflicts return a 409 JSON Response and empty selection a
// 400; the page reads both back off `fetcher.data` to render the banners.
// The ShopifyClient is built per-request from the shop's internal CUID via
// the canonical `clientForShop` factory; tests swap the factory via
// `__test__setShopifyClientFactory`.
//
// The browser-side Resource Picker is wired here via App Bridge's
// `useAppBridge().resourcePicker`. "Add products" opens the native picker;
// the chosen GIDs are staged in client state and shown in the list, then
// "Confirm scope" POSTs them (JSON-encoded) to the action above.

import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData } from "react-router";
import { useTranslation } from "react-i18next";
import { useAppBridge } from "@shopify/app-bridge-react";
import type { ColorReference, Drop } from "@prisma/client";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  DropNotEditableError,
  DropNotFoundError,
  ProductLockConflictError,
  lockScope,
  makeNameConnectors,
  type ProductLockConflict,
} from "../lib/drops";
import type { ShopifyClient } from "../lib/shopify/variantSnapshot";
import { DropWizardHeader } from "../components/DropWizardHeader";
import {
  DropScopeList,
  type ScopedProductRow,
} from "../components/DropScopeList";
import type {
  ColorReferenceRow,
  VariantSnapshotRow,
} from "../components/dropScopeList.helpers";

type ShopifyClientFactory = (
  shopId: string,
) => ShopifyClient | Promise<ShopifyClient>;

// The default factory is loaded lazily, inside the action, from a `.server.ts`
// module. Top-level `import` of the server module would pull `clientForShop`
// (and its `node:fs` chain) into the client bundle — React Router only strips
// server code reached from `loader`/`action`/`middleware`/`headers`, not from
// module-level initializers.
let shopifyClientFactory: ShopifyClientFactory | null = null;

// Test-only seam: routes can't easily vi.mock the variantSnapshot module
// because the SDK Session type leaks transitively. A module-scoped setter
// keeps the override surface narrow and explicit.
export function __test__setShopifyClientFactory(factory: ShopifyClientFactory): void {
  shopifyClientFactory = factory;
}

function staffIdFromSession(session: {
  onlineAccessInfo?: { associated_user?: { id?: number | string } };
}): string {
  const userId = session.onlineAccessInfo?.associated_user?.id;
  if (userId === undefined || userId === null) {
    return "unknown";
  }
  return String(userId);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// A product staged in the client-side selection before scope is locked.
// `variantCount` comes from the Resource Picker's `totalVariants` (or the
// persisted snapshot on re-entry); missing-color-ref badges are a post-lock
// concern (no variant snapshot exists until `lockScope` runs).
interface Image {
  id: string;
  altText?: string;
  originalSrc: string;
}

interface PickedProduct {
  readonly id: string;
  readonly title: string;
  readonly variantCount: number;
  readonly image?: Image;
}

interface LoaderData {
  readonly drop: Pick<Drop, "id" | "state" | "scopedProductIds" | "name">;
  readonly scopedProducts: ScopedProductRow[];
  readonly snapshot: VariantSnapshotRow[];
  readonly colorReferences: ColorReferenceRow[];
  readonly isLocked: boolean;
  // Seeds the client-side staging list when re-entering a draft that already
  // has products picked (or a locked drop being viewed read-only).
  readonly pickedSeed: PickedProduct[];
}

// What the action returns on the non-redirect paths, surfaced via fetcher.data
// so the page can render the conflict / empty-pick banners.
interface ScopeActionData {
  readonly conflicts?: ProductLockConflict[];
  readonly emptyPickError?: boolean;
  readonly error?: string;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const url = new URL(request.url);
  const dropId = url.searchParams.get("dropId");
  if (dropId === null || dropId === "") {
    return jsonResponse(400, { error: "missing dropId" });
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return jsonResponse(404, { error: "shop not found" });
  }

  const drop = await db.drop.findUnique({ where: { id: dropId } });
  if (drop === null || drop.shopId !== shop.id) {
    return jsonResponse(404, { error: "drop not found" });
  }

  const snapshot: VariantSnapshotRow[] = Array.isArray(drop.variantSnapshot)
    ? (drop.variantSnapshot as unknown as VariantSnapshotRow[])
    : [];

  const colorRefs: ColorReference[] =
    drop.scopedProductIds.length === 0
      ? []
      : await db.colorReference.findMany({
          where: {
            shopId: shop.id,
            productShopifyId: { in: drop.scopedProductIds },
          },
        });

  const variantCounts = new Map<string, number>();
  for (const row of snapshot) {
    variantCounts.set(row.productId, (variantCounts.get(row.productId) ?? 0) + 1);
  }

  const scopedProducts: ScopedProductRow[] = drop.scopedProductIds.map((productId) => {
    const titleFromSnapshot =
      snapshot.find((row) => row.productId === productId)?.productTitle ?? productId;
    return { productId, title: titleFromSnapshot, thumbnailUrl: null };
  });

  const pickedSeed: PickedProduct[] = drop.scopedProductIds.map((productId) => ({
    id: productId,
    title:
      snapshot.find((row) => row.productId === productId)?.productTitle ?? productId,
    variantCount: variantCounts.get(productId) ?? 0,
  }));

  const data: LoaderData = {
    drop: {
      id: drop.id,
      state: drop.state,
      scopedProductIds: drop.scopedProductIds,
      name: drop.name,
    },
    scopedProducts,
    snapshot,
    colorReferences: colorRefs.map((c) => ({
      productShopifyId: c.productShopifyId,
      colorLabel: c.colorLabel,
    })),
    isLocked: drop.state !== "DRAFT",
    pickedSeed,
  };
  return data;
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const form = await request.formData();
  const dropId = form.get("dropId");
  if (typeof dropId !== "string" || dropId === "") {
    return jsonResponse(400, { error: "missing dropId" });
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return jsonResponse(404, { error: "shop not found" });
  }

  const drop = await db.drop.findUnique({ where: { id: dropId } });
  if (drop === null || drop.shopId !== shop.id) {
    return jsonResponse(404, { error: "drop not found" });
  }

  const productGidsRaw = form.get("productGids");
  let productGids: string[];
  try {
    productGids = JSON.parse(typeof productGidsRaw === "string" ? productGidsRaw : "[]");
    if (!Array.isArray(productGids) || productGids.some((g) => typeof g !== "string")) {
      throw new Error("productGids must be a string array");
    }
  } catch {
    return jsonResponse(400, { error: "invalid productGids" });
  }

  if (productGids.length === 0) {
    return jsonResponse(400, { error: "empty pick", emptyPickError: true });
  }

  try {
    if (shopifyClientFactory === null) {
      const mod = await import("../lib/shopify/variantSnapshotClient.server");
      shopifyClientFactory = mod.clientForShopVariantSnapshot;
    }
    const shopifyClient = await shopifyClientFactory(shop.id);
    await lockScope({
      dropId: drop.id,
      productGids,
      staffId: staffIdFromSession(session as Parameters<typeof staffIdFromSession>[0]),
      db,
      shopifyClient,
      now: new Date(),
      nameConnectors: makeNameConnectors(),
    });
    return redirect(`/app/drops/new/upload?dropId=${drop.id}`);
  } catch (err) {
    if (err instanceof ProductLockConflictError) {
      return jsonResponse(409, { conflicts: err.conflicts });
    }
    if (err instanceof DropNotEditableError) {
      return jsonResponse(409, { error: "drop is not editable", currentState: err.currentState });
    }
    if (err instanceof DropNotFoundError) {
      return jsonResponse(404, { error: "drop not found" });
    }
    throw err;
  }
};

export default function DropScopePage() {
  const data = useLoaderData<typeof loader>() as LoaderData;
  const { t } = useTranslation();

  if (data.isLocked) {
    // Read-only view of a locked drop: the persisted snapshot drives the
    // rich variant-count + missing-color-ref badges. No picker, no Confirm.
    return (
      <s-page heading={t("drops.scope.title")}>
        <DropWizardHeader
          currentStep="scope"
          dropId={data.drop.id}
          dropState={data.drop.state}
        />
        <s-section>
          <s-paragraph>{t("drops.scope.subtitle")}</s-paragraph>
        </s-section>
        <s-banner tone="info">
          <s-paragraph>{t("drops.scope.lockedBanner")}</s-paragraph>
        </s-banner>
        <s-section>
          <DropScopeList
            dropId={data.drop.id}
            dropState={data.drop.state}
            products={data.scopedProducts}
            snapshot={data.snapshot}
            colorReferences={data.colorReferences}
          />
        </s-section>
      </s-page>
    );
  }

  return <DropScopeStaging data={data} />;
}

// The editable (DRAFT) scope step. Picks products via the App Bridge Resource
// Picker, stages them in client state, and POSTs the GIDs to lockScope on
// Confirm. Split from the page so the App Bridge hook never mounts in the
// read-only branch above.
function DropScopeStaging({ data }: { readonly data: LoaderData }) {
  const { t } = useTranslation();
  const shopify = useAppBridge();

  // Staged selection lives client-side until Confirm; seeded from any
  // already-persisted scope so re-entering a draft shows prior picks.
  const [picked, setPicked] = useState<PickedProduct[]>(() => [...data.pickedSeed]);

  const confirm = useFetcher<ScopeActionData>();
  const confirming = confirm.state !== "idle";
  const result = confirm.data;

  const openPicker = async () => {
    const selection = await shopify.resourcePicker({
      type: "product",
      multiple: true,
      action: "select",
      selectionIds: picked.map((p) => ({ id: p.id })),
    });
    if (selection === undefined) {
      return;
    }
    setPicked(
      selection.map((product) => ({
        id: product.id,
        title: product.title,
        variantCount: product.totalVariants,
        image: product.images?.[0]
      })),
    );
  };

  const removePicked = (id: string) =>
    setPicked((prev) => prev.filter((p) => p.id !== id));

  const confirmScope = () =>
    confirm.submit(
      { dropId: data.drop.id, productGids: JSON.stringify(picked.map((p) => p.id)) },
      { method: "post", action: `/app/drops/new/scope?dropId=${data.drop.id}` },
    );

  const hasConflicts = result?.conflicts !== undefined && result.conflicts.length > 0;
  const showEmptyError = result?.emptyPickError === true;

  return (
    <s-page heading={t("drops.scope.title")}>
      <s-button slot="primary-action" variant="primary" onClick={openPicker}>
        {t("drops.scope.addProducts")}
      </s-button>

      <DropWizardHeader
        currentStep="scope"
        dropId={data.drop.id}
        dropState={data.drop.state}
      />

      {/*<s-section>*/}
      {/*  <s-paragraph>{t("drops.scope.subtitle")}</s-paragraph>*/}
      {/*</s-section>*/}

      {hasConflicts ? (
        <s-banner tone="critical" heading={t("drops.scope.errorConflictTitle")}>
          <s-unordered-list>
            {result!.conflicts!.map((c) => (
              <s-list-item key={`${c.productGid}-${c.dropId}`}>
                {t("drops.scope.errorConflictRow", {
                  productGid: c.productGid,
                  dropName: c.dropName ?? c.dropId,
                  dropState: c.dropState,
                })}
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-banner>
      ) : null}

      {showEmptyError ? (
        <s-banner tone="critical">
          <s-paragraph>{t("drops.scope.errorEmptyPick")}</s-paragraph>
        </s-banner>
      ) : null}

      <s-section>
        {picked.length === 0 ? (
          // Empty-state wireframe: illustration → heading → body → primary
          // CTA → "OR" → secondary collection CTA. The collection picker is
          // intentionally disabled until collection→products expansion lands;
          // the affordance ships now so the layout doesn't change later.
          <s-stack
            direction="block"
            alignItems="center"
            gap="large"
            paddingBlock="large-500"
          >
            <s-box maxInlineSize="250px" maxBlockSize="250px">
              <s-image
                aspectRatio="1/1"
                src="https://res.cloudinary.com/mahmud-ajao/image/upload/v1780045497/Product_Empty_Drop_samrcx.png"
                alt="Floating apparel items looking for their matching product boxes"
              />
            </s-box>
            <s-stack direction="block" alignItems="center" gap="small-300">
              <s-heading>{t("drops.scope.emptyState.heading")}</s-heading>
              {/* s-paragraph has no alignment prop; center via the parent stack. */}
              <s-paragraph>{t("drops.scope.emptyState.body")}</s-paragraph>
            </s-stack>
            <s-button variant="primary" onClick={openPicker}>
              {t("drops.scope.emptyState.selectProducts")}
            </s-button>
            <s-text tone="neutral">— {t("drops.scope.emptyState.or")} —</s-text>
            <s-button
              variant="tertiary"
              disabled
              accessibilityLabel={t(
                "drops.scope.emptyState.selectCollectionComingSoon",
              )}
            >
              {t("drops.scope.emptyState.selectCollection")}
            </s-button>
          </s-stack>
        ) : (
          <s-stack direction="block" gap="small">
            {picked.map((product) => (
              <s-box
                key={product.id}
                padding="base"
                borderWidth="base"
                borderRadius="base"
              >
                <s-stack direction="inline" gap="base" alignItems="center">
                  <s-thumbnail
                    src={product?.image?.originalSrc || undefined}
                    alt={product?.image?.altText || undefined}
                    size="base"
                  ></s-thumbnail>
                  <s-stack direction="block" gap="small-200">
                    <s-text>{product.title}</s-text>
                    <s-badge>
                      {t("drops.scope.variantCount", {
                        count: product.variantCount,
                      })}
                    </s-badge>
                  </s-stack>
                  <s-stack alignItems="end">
                    <s-button
                      tone="critical"
                      variant="tertiary"
                      onClick={() => removePicked(product.id)}
                    >
                      {t("drops.scope.remove")}
                    </s-button>
                  </s-stack>
                </s-stack>
              </s-box>
            ))}
          </s-stack>
        )}
      </s-section>

      <s-stack alignItems="end">
        <s-button
          variant="primary"
          disabled={picked.length === 0}
          loading={confirming}
          onClick={confirmScope}
        >
          {t("drops.scope.confirmScope")}
        </s-button>
      </s-stack>
    </s-page>
  );
}
