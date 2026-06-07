// nameConnectors — bridges the i18n singleton to the pure `deriveName` helper.
//
// `deriveName` is deliberately locale-agnostic: it takes plain connector
// strings. This module is the ONE place that resolves those strings from the
// `drops.name.*` i18n keys, so both the scope action and the backfill script
// share identical wording. Keeping it here (not inline in the action) avoids
// importing the React-oriented i18n singleton into more route modules than
// necessary and guarantees the two call sites can't drift.

import i18n from "../i18n";

import type { DeriveNameConnectors } from "./deriveName";

export function makeNameConnectors(): DeriveNameConnectors {
  return {
    join: i18n.t("drops.name.join"),
    andMore: (first: string, count: number) =>
      i18n.t("drops.name.andMore", { first, count }),
  };
}
