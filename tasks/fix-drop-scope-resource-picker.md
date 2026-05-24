# Fix: Drop Scope — wire the browser-side Resource Picker

## Problem (diagnosis, not assumption)

PR #11 (the "#45" the report references) merged the scope page's **action**
(`lockScope` consumer) but never shipped the **browser-side Resource Picker
UI** the PR description implied. Verified on `main`:

- `grep -rn -i "resourcepicker|app-bridge|window.shopify"` across `app/` →
  zero matches. No picker is ever opened.
- `app/routes/app.drops.new.scope.tsx` default component renders the header,
  a subtitle, conditional banners, and `DropScopeList` — **no button, no
  picker trigger, no form that submits `productGids`.** A merchant cannot
  add a single product.
- The i18n keys `drops.scope.addProducts` ("Add products") and
  `drops.scope.confirmScope` ("Confirm scope") already exist in `en.json`
  but are never rendered — the UI was scoped and abandoned mid-build.

### Secondary defects found while diagnosing

1. **`console.log(data)` at `app.drops.new.scope.tsx:219`** — debug artifact
   shipped to `main`.
2. **Remove is broken.** `DropScopeList.tsx` POSTs `intent=remove` +
   `productId`, but the route action never reads `intent` — it parses the
   missing `productGids` as `[]` and returns `400 { emptyPickError }`.
3. **Conflict/empty banners are dead code.** The loader hardcodes
   `conflict: null` and `emptyPickError: false`; the action returns raw JSON
   `Response`s (409/400) that the page never re-renders. The styled banners
   can never display through the normal flow.

## Decisions

- **Selection model: two-step (pick → confirm).** "Add products" opens the
  App Bridge Resource Picker and stages the selection in client state shown
  in the in-app list; a separate "Confirm scope" primary action POSTs the
  gids to the existing `lockScope` action. Matches the existing
  `addProducts`/`confirmScope` copy and PR smoke steps 4 & 5. (User-confirmed.)
- **App Bridge API: `window.shopify.resourcePicker(...)`.** `app/routes/app.tsx`
  mounts `<AppProvider embedded apiKey>` with `@shopify/app-bridge-react` ^4.2.4,
  so the global `shopify` object is available. No hook import needed; we add a
  narrow global type since `app/globals.d.ts` doesn't declare it.
- **Button wiring follows the established Polaris precedent** in
  `app.drops._index.tsx`: bare `s-button` (no wrapping `<Form>`) +
  `useFetcher().submit()` for the programmatic POST, per-fetcher `loading`
  to block double-clicks. (See memory: Polaris layout rules.)
- **Preserve the action contract.** The action already consumes
  JSON-encoded `productGids` and is fully integration-tested; the UI must
  submit exactly that shape so the existing tests stay green.

## Tasks

- [x] 1. ~~Add a typed `window.shopify` global~~ **Revised:** use
      `useAppBridge()` from `@shopify/app-bridge-react` — it returns a typed
      `ShopifyGlobal` (incl. `resourcePicker`), so no hand-rolled global is
      needed. Cleaner and the documented pattern. **AC met:** typecheck clean,
      no `as any`.
- [x] 2. Resource Picker trigger: "Add products" `s-button` in the
      primary-action slot calls `shopify.resourcePicker({ type: "product",
      multiple: true, action: "select", selectionIds })`, seeded from prior
      picks, staging the selection in client state.
- [x] 3. "Confirm scope" primary action POSTs JSON-encoded `productGids` via a
      fetcher; disabled when empty; per-fetcher `loading`. Happy path 302s to
      `/app/drops/new/upload?dropId=<id>` (asserted by the integration test).
- [x] 4. Conflict + empty-pick banners now read off `fetcher.data`. **Revised
      vs plan:** kept the action returning the same JSON `Response`s (so all
      integration tests stay green — `data()` would have dropped the `.status`
      the foreign-shop test asserts) and surfaced them via the fetcher, the
      same pattern `app.drops._index.tsx` already uses for skip-trial. Zero
      contract drift, zero test changes.
- [x] 5. Remove: **revised to client-side.** In the two-step model the staged
      selection lives in client state pre-lock (`scopedProductIds` is empty
      until Confirm), so Remove edits client state. The old server-POST Remove
      in `DropScopeList` is now unreachable (that component only renders in the
      locked/read-only branch where `canRemove` is false) — left untouched to
      keep the diff minimal.
- [x] 6. Deleted the stray `console.log(data)` (it was an uncommitted local
      edit, not on `main`). `grep` clean.
- [x] 7. Verified: `pnpm typecheck` clean, `pnpm lint` clean for this file
      (only pre-existing errors elsewhere), `pnpm build` succeeds, and
      integration suites green: scope+new routes 11/11, drops 17/17, shopify
      7/7, helpers 7/7.

## Review

### Summary of changes
`app/routes/app.drops.new.scope.tsx` only:
- Wired the browser-side Resource Picker via `useAppBridge().resourcePicker`.
- Split the page into a read-only locked branch (snapshot-driven
  `DropScopeList`) and a `DropScopeStaging` component for the DRAFT step.
- Staging: "Add products" → picker → client-state list (title +
  variant-count, per-row client-side Remove) → "Confirm scope" → fetcher POST
  of `productGids` → `lockScope` (unchanged) → redirect to upload.
- Conflict / empty-pick banners now render from `fetcher.data`.
- Loader: dropped the dead `conflict`/`emptyPickError` fields; added
  `pickedSeed` to re-hydrate staging on re-entry.
- Removed the stray `console.log`.

### Technical decisions
- **`useAppBridge()` over a global d.ts** — official typed surface, no `any`.
- **Action `Response`s unchanged** — preserves the tested contract; banners
  read via `fetcher.data` (existing precedent in `app.drops._index.tsx`).
- **Two-step pick→confirm** (user-confirmed) — matches existing copy.
- **Client-side staging/remove** — `scopedProductIds` isn't persisted until
  Confirm, so a server-side remove would operate on an empty set.

### Impact
- No changes to `lockScope`, the action contract, or any other route.
- `DropScopeList`'s Remove form is now dead code (unreachable) but left in
  place to keep the diff surgical; a follow-up could delete it.

### Testing evidence
- `pnpm typecheck` → clean. `pnpm build` → success.
- Integration: scope+new 11/11, drops 17/17, variantSnapshot 7/7, helpers 7/7.

### Limitations / not verified by me
- **The live picker has not been exercised in a browser** against a dev store
  (no embedded Shopify session reachable from this environment). The
  `resourcePicker` call is type-correct and follows the documented pattern,
  and the route builds + SSRs, but its runtime behavior on a real store is
  unverified. Manual smoke (PR steps 3–7) remains for a reviewer with a dev
  store.

### Future considerations
- Delete the now-unreachable Remove form in `DropScopeList` (#46 UX pass).
- Missing-color-ref badges don't show during staging (no snapshot pre-lock);
  they appear post-lock in the read-only view. Acceptable per data model.
