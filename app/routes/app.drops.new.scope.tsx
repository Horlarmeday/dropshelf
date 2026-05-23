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
// upload step. Conflicts render a critical banner; empty selection returns
// 400. The ShopifyClient is built per-request from the Shopify session;
// tests swap the factory via `__test__setShopifyClientFactory`.
//
// The Resource Picker browser integration itself lands on the client side
// (App Bridge Web Component); this file handles the form POST it produces.

import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData } from "react-router";
import { useTranslation } from "react-i18next";
import type { ColorReference, Drop } from "@prisma/client";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  DropNotEditableError,
  DropNotFoundError,
  ProductLockConflictError,
  lockScope,
  type ProductLockConflict,
} from "../lib/drops";
import {
  clientForSession,
  type ShopifyClient,
} from "../lib/shopify/variantSnapshot";
import { DropWizardHeader } from "../components/DropWizardHeader";
import {
  DropScopeList,
  type ScopedProductRow,
} from "../components/DropScopeList";
import type {
  ColorReferenceRow,
  VariantSnapshotRow,
} from "../components/dropScopeList.helpers";

type ShopifyClientFactory = (session: {
  shop: string;
  accessToken?: string | null;
}) => ShopifyClient;

let shopifyClientFactory: ShopifyClientFactory = (session) =>
  clientForSession(
    session as Parameters<typeof clientForSession>[0],
  );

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

interface LoaderData {
  readonly drop: Pick<Drop, "id" | "state" | "scopedProductIds" | "name">;
  readonly scopedProducts: ScopedProductRow[];
  readonly snapshot: VariantSnapshotRow[];
  readonly colorReferences: ColorReferenceRow[];
  readonly isLocked: boolean;
  readonly conflict: { conflicts: ProductLockConflict[] } | null;
  readonly emptyPickError: boolean;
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

  const scopedProducts: ScopedProductRow[] = drop.scopedProductIds.map((productId) => {
    const titleFromSnapshot =
      snapshot.find((row) => row.productId === productId)?.productTitle ?? productId;
    return { productId, title: titleFromSnapshot, thumbnailUrl: null };
  });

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
    conflict: null,
    emptyPickError: false,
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
    const shopifyClient = shopifyClientFactory({
      shop: session.shop,
      accessToken: (session as { accessToken?: string | null }).accessToken ?? null,
    });
    await lockScope({
      dropId: drop.id,
      productGids,
      staffId: staffIdFromSession(session as Parameters<typeof staffIdFromSession>[0]),
      db,
      shopifyClient,
      now: new Date(),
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

      {data.isLocked ? (
        <s-banner tone="info">
          <s-paragraph>{t("drops.scope.lockedBanner")}</s-paragraph>
        </s-banner>
      ) : null}

      {data.conflict !== null && data.conflict.conflicts.length > 0 ? (
        <s-banner tone="critical">
          <s-paragraph>{t("drops.scope.errorConflictTitle")}</s-paragraph>
          <ul>
            {data.conflict.conflicts.map((c) => (
              <li key={`${c.productGid}-${c.dropId}`}>
                {t("drops.scope.errorConflictRow", {
                  productGid: c.productGid,
                  dropName: c.dropName ?? c.dropId,
                  dropState: c.dropState,
                })}
              </li>
            ))}
          </ul>
        </s-banner>
      ) : null}

      {data.emptyPickError ? (
        <s-banner tone="critical">
          <s-paragraph>{t("drops.scope.errorEmptyPick")}</s-paragraph>
        </s-banner>
      ) : null}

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
