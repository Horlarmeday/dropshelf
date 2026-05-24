// DropScopeList — the in-app list of products the merchant has picked
// for this Drop. One row per Product GID; columns are thumbnail, title,
// variant-count badge, missing-color-ref badge, and a Remove button.
//
// Pure helpers (variant-count tally, missing-color-ref count) live in
// dropScopeList.helpers.ts so they can be unit-tested without spinning
// up JSDOM + Web Component shims.

import type { DropState } from "@prisma/client";
import { useFetcher } from "react-router";
import { useTranslation } from "react-i18next";

import {
  computeMissingColorRefCount,
  computeVariantCountByProduct,
  type ColorReferenceRow,
  type VariantSnapshotRow,
} from "./dropScopeList.helpers";

export interface ScopedProductRow {
  readonly productId: string;
  readonly title: string;
  readonly thumbnailUrl: string | null;
}

export interface DropScopeListProps {
  readonly dropId: string;
  readonly dropState: DropState;
  readonly products: readonly ScopedProductRow[];
  readonly snapshot: readonly VariantSnapshotRow[];
  readonly colorReferences: readonly ColorReferenceRow[];
}

interface ScopeRowProps {
  readonly dropId: string;
  readonly canRemove: boolean;
  readonly product: ScopedProductRow;
  readonly variantCount: number;
  readonly missing: number;
}

// One row per scoped product. Each owns its own fetcher so clicking Remove
// shows a loader (and blocks a double-click) only on that row's button, not
// across the whole list.
function ScopeRow({ dropId, canRemove, product, variantCount, missing }: ScopeRowProps) {
  const { t } = useTranslation();
  const remove = useFetcher();
  const removing = remove.state !== "idle";

  return (
    <s-section>
      <s-stack direction="inline" gap="base" alignItems="center">
        {product.thumbnailUrl !== null ? (
          <s-image
            src={product.thumbnailUrl}
            alt={product.title}
            aspectRatio="1/1"
          />
        ) : null}
        <s-stack direction="block" gap="small">
          <s-text>{product.title}</s-text>
          <s-stack direction="inline" gap="small">
            <s-badge>
              {t("drops.scope.variantCount", { count: variantCount })}
            </s-badge>
            {missing > 0 ? (
              <s-badge tone="warning">
                {t("drops.scope.missingColorRefs", { count: missing })}
              </s-badge>
            ) : null}
          </s-stack>
        </s-stack>
        {canRemove ? (
          <remove.Form method="post" action={`/app/drops/new/scope?dropId=${dropId}`}>
            <input type="hidden" name="intent" value="remove" />
            <input type="hidden" name="productId" value={product.productId} />
            <s-button type="submit" variant="tertiary" loading={removing}>
              {t("drops.scope.remove")}
            </s-button>
          </remove.Form>
        ) : null}
      </s-stack>
    </s-section>
  );
}

export function DropScopeList(props: DropScopeListProps) {
  const { t } = useTranslation();
  const variantCounts = computeVariantCountByProduct(props.snapshot);
  const missingColorRefs = computeMissingColorRefCount(props.snapshot, props.colorReferences);
  const canRemove = props.dropState === "DRAFT";

  if (props.products.length === 0) {
    return (
      <s-paragraph>{t("drops.scope.empty")}</s-paragraph>
    );
  }

  return (
    <s-stack direction="block" gap="small">
      {props.products.map((product) => (
        <ScopeRow
          key={product.productId}
          dropId={props.dropId}
          canRemove={canRemove}
          product={product}
          variantCount={variantCounts.get(product.productId) ?? 0}
          missing={missingColorRefs.get(product.productId) ?? 0}
        />
      ))}
    </s-stack>
  );
}
