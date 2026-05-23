# DropShelf Wireframes — Key Screens

Layouts in ASCII for spatial intent + Polaris Web Component trees for build handoff. Settings sections and minor screens described in prose at the end.

Notation:
- `<s-foo>` = Polaris Web Component element
- All routes assume `/app/...` prefix (Shopify embedded auth scope)
- Inside `<s-app-nav>` already from `app/routes/app.tsx`

---

## 1. Drops List — `/app/drops` (also `/app` index redirect)

### Layout (desktop, ~1200px)

```
┌─────────────────────────────────────────────────────────────────────┐
│  Drops                                                  [ New Drop ]│  ← <s-page> title bar
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  In progress (2)                                                    │
│  ┌──────────────────────────────────┬──────────────────────────┐    │
│  │ Spring '26 Tee Restock           │ Linen Collection         │    │
│  │ ●●●●●●●●○○  142/200 photos       │ ●●○○○○○○○○ 23/120 photos │    │
│  │ Processing • ETA 2 min           │ Uploading                │    │
│  │ [ Open Drop → ]                  │ [ Open Drop → ]          │    │
│  └──────────────────────────────────┴──────────────────────────┘    │
│                                                                     │
│  Recent drops                                                       │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │ Name              Date         Photos  Status    Saved     │    │
│  │ ─────────────────────────────────────────────────────────  │    │
│  │ Q1 Hoodie Drop    May 12       187     Completed  ~3.9 hrs │    │
│  │ Knit Set Restock  May 4        62      Completed  ~1.3 hrs │    │
│  │ Winter Outerwear  Apr 28       234     Completed  ~4.8 hrs │    │
│  │ ...                                                        │    │
│  └─────────────────────────────────────────────────────────────┘    │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Empty state (no drops ever)

```
┌─────────────────────────────────────────────────────────────────────┐
│  Drops                                                  [ New Drop ]│
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│                       [ illustration ]                              │
│                                                                     │
│        Turn your photo dump into a finished catalog in minutes.     │
│                                                                     │
│                       [ Run your first Drop ]                       │
│                                                                     │
│                          How DropShelf works →                      │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Component tree

```html
<s-page>
  <s-page-header>
    <s-heading>Drops</s-heading>
    <Form method="post" action="/app/drops/new" slot="primary-action">
      <s-button type="submit" variant="primary">New Drop</s-button>
    </Form>
  </s-page-header>

  <!-- Hidden when no in-progress drops exist -->
  <s-section heading="In progress">
    <s-grid columns={2} gap="loose">
      {inProgress.map(drop => (
        <s-card>
          <s-stack gap="tight">
            <s-text variant="heading-md">{drop.name}</s-text>
            <s-progress-bar value={drop.processed} max={drop.total} />
            <s-text tone="subdued">
              {drop.state === 'PROCESSING'
                ? `Processing · ETA ${drop.etaMin} min`
                : `Uploading · ${drop.processed}/${drop.total}`}
            </s-text>
            {drop.needsReview && (
              <s-badge tone="attention">Needs review</s-badge>
            )}
            <s-button href={`/app/drops/${drop.id}/processing`}>
              Open Drop →
            </s-button>
          </s-stack>
        </s-card>
      ))}
    </s-grid>
  </s-section>

  <s-section heading="Recent drops">
    <s-table>
      <s-table-header-row>
        <s-table-header>Name</s-table-header>
        <s-table-header>Date</s-table-header>
        <s-table-header>Photos</s-table-header>
        <s-table-header>Status</s-table-header>
        <s-table-header>Time saved</s-table-header>
      </s-table-header-row>
      {recent.map(d => (
        <s-table-row href={`/app/drops/${d.id}/summary`}>
          <s-table-cell>{d.name}</s-table-cell>
          <s-table-cell>{formatDate(d.completedAt)}</s-table-cell>
          <s-table-cell>{d.photoCount}</s-table-cell>
          <s-table-cell><s-badge>{d.state}</s-badge></s-table-cell>
          <s-table-cell>~{d.hoursSaved} hrs</s-table-cell>
        </s-table-row>
      ))}
    </s-table>
  </s-section>
</s-page>
```

---

## 2. Scope Picker — `/app/drops/new/scope?dropId=<id>`

The merchant's first wizard step. Picks the Products this Drop will bind photos to and freezes the variant snapshot. Once "Confirm scope" is clicked the Drop transitions `DRAFT → SCOPED` and the scope is immutable for the life of the Drop (#11).

### Layout — empty (fresh draft)

```
┌─────────────────────────────────────────────────────────────────────┐
│  Pick the products in this Drop                                     │  ← <s-page> heading
├─────────────────────────────────────────────────────────────────────┤
│  ● Scope ─── ○ Upload ─── ○ Processing ─── ○ Review ─── ○ Summary   │  ← DropWizardHeader
│                                                  [ Save and exit ]  │
├─────────────────────────────────────────────────────────────────────┤
│  Lock the variant set the matching pipeline will bind your photos   │
│  to.                                                                │
│                                                                     │
│                       [ + Add products ]                            │
│                                                                     │
│  No products picked yet. Click Add products to choose from your     │
│  catalog.                                                           │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Layout — populated (after Resource Picker pick)

```
┌─────────────────────────────────────────────────────────────────────┐
│  Pick the products in this Drop                                     │
├─────────────────────────────────────────────────────────────────────┤
│  ● Scope ─── ○ Upload ─── ○ Processing ─── ○ Review ─── ○ Summary   │
│                                                  [ Save and exit ]  │
├─────────────────────────────────────────────────────────────────────┤
│  Lock the variant set the matching pipeline will bind your photos.  │
│                                                                     │
│                       [ + Add products ]                            │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │ [img] Spring Tee     [ 8 variants ] [ Missing color refs (2) ]    [ Remove ] │
│  │ [img] Linen Shirt    [ 12 variants ]                          [ Remove ] │
│  │ [img] Knit Beanie    [ 4 variants ]  [ Missing color refs (1) ]    [ Remove ] │
│  └─────────────────────────────────────────────────────────────┘    │
│                                                                     │
│                                          [ Confirm scope → ]        │
└─────────────────────────────────────────────────────────────────────┘
```

### Layout — lock conflict

```
┌─────────────────────────────────────────────────────────────────────┐
│  Pick the products in this Drop                                     │
├─────────────────────────────────────────────────────────────────────┤
│  ● Scope ─── ○ Upload ─── ○ Processing ─── ○ Review ─── ○ Summary   │
├─────────────────────────────────────────────────────────────────────┤
│  ⚠  Some products are already in another Drop                      │
│    • Spring Tee is held by Drop "Q1 Restock" (SCOPED)              │
│    • Knit Beanie is held by Drop "Winter '25" (UPLOADING)          │
│                                                                     │
│                       [ + Add products ]                            │
│  (list of remaining valid picks renders below; conflicting rows    │
│   are absent — merchant re-picks)                                  │
└─────────────────────────────────────────────────────────────────────┘
```

### Layout — read-only (state ≠ DRAFT)

```
┌─────────────────────────────────────────────────────────────────────┐
│  Pick the products in this Drop                                     │
├─────────────────────────────────────────────────────────────────────┤
│  ✓ Scope ━━ ● Upload ─── ○ Processing ─── ○ Review ─── ○ Summary    │
├─────────────────────────────────────────────────────────────────────┤
│  ⓘ  Scope is locked.                                                │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │ [img] Spring Tee     [ 8 variants ]                         │    │
│  │ [img] Linen Shirt    [ 12 variants ]                        │    │
│  └─────────────────────────────────────────────────────────────┘    │
│  (Add products and Remove affordances hidden)                       │
└─────────────────────────────────────────────────────────────────────┘
```

### Component tree

```html
<s-page heading="Pick the products in this Drop">
  <DropWizardHeader currentStep="scope" dropId={dropId} dropState={drop.state} />

  <s-section>
    <s-paragraph>Lock the variant set the matching pipeline will bind your photos to.</s-paragraph>
  </s-section>

  {isLocked && (
    <s-banner tone="info"><s-paragraph>Scope is locked.</s-paragraph></s-banner>
  )}

  {conflict !== null && (
    <s-banner tone="critical">
      <s-paragraph>Some products are already in another Drop</s-paragraph>
      <ul>
        {conflict.conflicts.map(c => (
          <li key={`${c.productGid}-${c.dropId}`}>
            {c.productGid} is held by Drop {c.dropName} ({c.dropState})
          </li>
        ))}
      </ul>
    </s-banner>
  )}

  {emptyPickError && (
    <s-banner tone="critical">
      <s-paragraph>Pick at least one product before confirming scope.</s-paragraph>
    </s-banner>
  )}

  <s-section>
    <!-- App Bridge Resource Picker — Products only, multiple: true. On
         confirm, the selected GIDs are POSTed to this route's action as
         a JSON-encoded `productGids` form field. -->
    <ResourcePickerButton onSelect={gids => submitScope(gids)}>
      + Add products
    </ResourcePickerButton>

    <DropScopeList
      dropId={drop.id}
      dropState={drop.state}
      products={scopedProducts}
      snapshot={snapshot}
      colorReferences={colorReferences}
    />
  </s-section>

  {/* Confirm-scope CTA renders inside the Resource Picker's confirm
      callback path; it submits the picker selection to the route action.
      For the read-only state (drop.state !== 'DRAFT') the CTA is absent. */}
</s-page>
```

`DropScopeList` is a thin custom component (Polaris-WC, no Polaris React per ADR 0005). Each row: thumbnail · title · variant-count badge · missing-color-ref badge (count of *distinct* missing color labels for that product — Red missing on 5 variants counts as 1, matching #19's per-color JIT capture surface) · Remove button (DRAFT only).

### Behavior notes

- **Add products** opens the App Bridge Resource Picker (`@shopify/app-bridge-react`) filtered to `Products`, `multiple: true`. The merchant's selection round-trips through the action handler, which calls `lockScope` and on success 302s to `/app/drops/new/upload?dropId=<id>`. The picker's *Confirm* button **is** the "Confirm scope" CTA — there is no separate button in the in-app list once the picker round-trip is wired.
- **Lock-conflict banner** renders when the action returns 409. The picker is re-openable; conflicting GIDs are visually disabled in the picker via `selectMultiple: { ... }` filtering on the next open (browser-side detail, owned by the Resource Picker integration).
- **Save and exit** posts to `/app/drops`. For `DRAFT`/`SCOPED` no confirmation modal is needed (nothing to lose). The mid-upload modal lives in #17.
- **Back arrow** is not shown on the scope page — Scope is step 1.

### Out of scope (covered elsewhere)

- The Color Reference *capture modal* triggered when a merchant clicks the missing-color-refs badge: **#19**. This wireframe only surfaces the badge.
- The full Drops list polish (row-click smart routing, time-saved badges): **#20**.
- The `products/update` webhook that flags affected SCOPED drops as stale: **#24**.

---

## 3. Upload Step — `/app/drops/new/upload`

### Layout — empty state, then populated

**Empty (no files dropped yet):**

```
┌─────────────────────────────────────────────────────────────────────┐
│  ← Back   ● Scope ━━ ● Upload ─── ○ Processing ─── ○ Review         │
├─────────────────────────────────────────────────────────────────────┤
│  Upload photos                                  [ Save and exit ]   │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │                                                             │    │
│  │                  ☁  Drop your photos here                    │    │
│  │                                                             │    │
│  │                   or click to browse                        │    │
│  │                                                             │    │
│  │           JPG, PNG · up to 50 MB each                       │    │
│  │                                                             │    │
│  └─────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  Drop scope: 8 Products · 41 variants                               │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

**Populated (during/after upload):**

```
┌─────────────────────────────────────────────────────────────────────┐
│  ← Back   ● Scope ━━ ● Upload ─── ○ Processing ─── ○ Review         │
├─────────────────────────────────────────────────────────────────────┤
│  Upload photos                                  [ Save and exit ]   │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │   Drop more photos here, or click to add                    │    │
│  └─────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  142 photos uploaded · 12 uploading · 0 failed                      │
│  Estimated cost: 154 credits (you have 510)                         │
│                                                                     │
│  ┌────┬────┬────┬────┬────┬────┬────┬────┬────┬────┐                │
│  │ ✓  │ ✓  │ ✓  │ ↑80%│ ✓  │ ✓  │ ↑45%│ ✓  │ ✓  │ ✓  │  ...           │
│  └────┴────┴────┴────┴────┴────┴────┴────┴────┴────┘                │
│                                                                     │
│                                          [ Process 154 photos → ]   │
└─────────────────────────────────────────────────────────────────────┘
```

### Component tree

```html
<s-page>
  <DropWizardHeader currentStep="upload" dropId={dropId} />

  <s-page-header>
    <s-heading>Upload photos</s-heading>
    <s-button slot="secondary-action" variant="tertiary" onClick={saveAndExit}>
      Save and exit
    </s-button>
  </s-page-header>

  <s-file-picker
    accept="image/jpeg,image/png"
    multiple
    onDrop={handleDrop}
    state={assets.length === 0 ? 'empty' : 'compact'}
  >
    {assets.length === 0
      ? 'Drop your photos here, or click to browse · JPG, PNG up to 50 MB'
      : 'Drop more photos here, or click to add'}
  </s-file-picker>

  <s-banner tone="info">
    <s-text>Drop scope: {scope.productCount} Products · {scope.variantCount} variants</s-text>
  </s-banner>

  {assets.length > 0 && (
    <>
      <s-stack direction="horizontal" gap="loose">
        <s-text>{uploaded} photos uploaded</s-text>
        <s-text tone="subdued">{uploading} uploading</s-text>
        {failed > 0 && <s-text tone="critical">{failed} failed</s-text>}
      </s-stack>

      <s-text tone="subdued">
        Estimated cost: {readyCount} credits (you have {balance})
      </s-text>

      <s-thumbnail-grid columns={10}>
        {assets.map(a => (
          <UploadThumb asset={a} key={a.id} />
        ))}
      </s-thumbnail-grid>

      <s-button
        variant="primary"
        disabled={uploading > 0 || readyCount === 0}
        onClick={() => navigate(`/app/drops/${dropId}/processing`)}
      >
        Process {readyCount} photos →
      </s-button>
    </>
  )}
</s-page>
```

`UploadThumb` (custom thin wrapper, ~30 LOC) handles the per-photo state badge (✓ done, ↑NN% uploading, ⚠ failed) and a thumbnail preview from the local File object's `URL.createObjectURL`.

---

## 4. Processing Screen — `/app/drops/:dropId/processing`

### Layout

```
┌─────────────────────────────────────────────────────────────────────┐
│  ← Back   ✓ Scope ━━ ✓ Upload ━━ ● Processing ─── ○ Review          │
├─────────────────────────────────────────────────────────────────────┤
│  Processing your Drop                            Email me when done │
│                                                                     │
│              142 of 200 photos                                      │
│              ●●●●●●●●●●●●●●●●○○○○○○                                  │
│              ETA 1 min 50 sec                                       │
│                                                                     │
│  Background removal    ●●●●●●●●●●●●●●●●●●●●  195/200                │
│  Matching to variants  ●●●●●●●●●●●●●●●●○○○○  142/200                │
│  Uploading to Shopify  ●●●●●●●●●○○○○○○○○○○○   87/200                │
│                                                                     │
│  ┌────┬────┬────┬────┬────┬────┬────┬────┬────┬────┐                │
│  │ ✓  │ ✓  │ ✓  │ ⚡ │ ⚡ │ ✓  │ ✓  │ ☁  │ ☁  │ …  │  ← virtualized │
│  │ ✓  │ ⚡ │ ✓  │ ✓  │ ⚡ │ ⚡ │ ☁  │ ☁  │ ☁  │ …  │     grid       │
│  └────┴────┴────┴────┴────┴────┴────┴────┴────┴────┘                │
│   Legend:  ✓ done   ⚡ classifying   ☁ uploading                     │
│                                                                     │
│  ⚠ 8 photos need your review when processing completes.             │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Component tree

```html
<s-page>
  <DropWizardHeader currentStep="processing" dropId={dropId} />

  <s-page-header>
    <s-heading>Processing your Drop</s-heading>
    <s-button slot="secondary-action" variant="tertiary" onClick={emailMeWhenDone}>
      Email me when done
    </s-button>
  </s-page-header>

  <s-card>
    <s-stack gap="loose" align="center">
      <s-text variant="heading-xl">
        {totalDone} of {totalAssets} photos
      </s-text>
      <s-progress-bar value={totalDone} max={totalAssets} size="large" />
      <s-text tone="subdued">ETA {formatEta(etaSec)}</s-text>
    </s-stack>
  </s-card>

  <s-card heading="Pipeline stages">
    <s-stack gap="tight">
      <StageRow label="Background removal" done={stages.bgRemoval} total={totalAssets} />
      <StageRow label="Matching to variants" done={stages.classify} total={totalAssets} />
      <StageRow label="Uploading to Shopify" done={stages.bind} total={totalAssets} />
    </s-stack>
  </s-card>

  <VirtualizedThumbGrid
    assets={assets}
    cellSize={64}
    onUpdate={applyEventsBatched250ms}
  />

  {pendingReviewCount > 0 && (
    <s-banner tone="attention">
      <s-text>
        {pendingReviewCount} photos need your review when processing completes.
      </s-text>
    </s-banner>
  )}
</s-page>
```

`StageRow` is a small composition: label + `<s-progress-bar size="small">` + count text.

`VirtualizedThumbGrid` is a custom component (~80 LOC). Uses `react-virtuoso` or hand-rolled IntersectionObserver. Subscribes to the page-level SSE store; batches updates every 250ms via `requestIdleCallback`.

SSE subscription happens at the page level via `useEventSource('/app/drops/:dropId/events')`. Reconnects automatically; surfaces a subtle "Reconnecting…" banner if disconnected for >3 sec.

---

## 5. Review Queue Screen — `/app/drops/:dropId/review`

### Layout

```
┌─────────────────────────────────────────────────────────────────────┐
│  ← Back   ✓ Scope ━━ ✓ Upload ━━ ✓ Processing ━━ ● Review           │
├─────────────────────────────────────────────────────────────────────┤
│  Review 8 matches                                                   │
│  Sorted by confidence — lowest first.                               │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │ ┌─────────┐                                                 │    │
│  │ │         │  Match confidence: 62%                          │    │
│  │ │  photo  │                                                 │    │
│  │ │         │  Product:  [ Spring Crewneck ▾ ]                │    │
│  │ │         │  Color:    [ Sage ▾ ]  ▣ #9CAF88 ← reference   │    │
│  │ │         │  Role:     [ Hero ▾ ]                           │    │
│  │ └─────────┘                                                 │    │
│  │              [ Reject ]                    [ Accept ✓ ]     │    │
│  └─────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │ ┌─────────┐  Match confidence: 71%                          │    │
│  │ │  photo  │  Product:  [ Linen Set ▾ ]                      │    │
│  │ │         │  Color:    [ Cream ▾ ]  ▣ #F5F1E8               │    │
│  │ │         │  Role:     [ Gallery ▾ ]                        │    │
│  │ └─────────┘  [ Reject ]                  [ Accept ✓ ]       │    │
│  └─────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  ...                                                                │
│                                                                     │
│                                       [ Finish Drop → ] (disabled)  │
│                                       Resolve all items first.       │
└─────────────────────────────────────────────────────────────────────┘
```

### Component tree

```html
<s-page>
  <DropWizardHeader currentStep="review" dropId={dropId} />

  <s-page-header>
    <s-heading>Review {pending.length} matches</s-heading>
  </s-page-header>

  <s-text tone="subdued">Sorted by confidence — lowest first.</s-text>

  <s-stack gap="loose">
    {pending.map(item => (
      <ReviewCard key={item.id} item={item} scope={scope} onDecide={handleDecide} />
    ))}
  </s-stack>

  <s-button
    variant="primary"
    disabled={pending.length > 0}
    href={`/app/drops/${dropId}/summary`}
  >
    Finish Drop →
  </s-button>
  {pending.length > 0 && (
    <s-text tone="subdued">Resolve all items first.</s-text>
  )}
</s-page>
```

`ReviewCard` composition:

```html
<s-card>
  <s-stack direction="horizontal" gap="loose" align="start">
    <s-thumbnail src={item.r2Url} size="large" />

    <s-stack gap="tight" flex={1}>
      <s-text variant="heading-sm">
        Match confidence: {Math.round(item.confidence * 100)}%
      </s-text>

      <s-stack direction="horizontal" gap="tight">
        <s-text>Product:</s-text>
        <s-select
          value={item.proposedProductShopifyId}
          options={scope.products}
          onChange={v => onDecide({ ...item, productId: v, decision: 'CORRECTED' })}
        />
      </s-stack>

      <s-stack direction="horizontal" gap="tight">
        <s-text>Color:</s-text>
        <s-select
          value={item.proposedColor}
          options={colorsForProduct(item.proposedProductShopifyId)}
          onChange={v => onDecide({ ...item, color: v, decision: 'CORRECTED' })}
        />
        {colorReference?.hex && <ColorSwatch hex={colorReference.hex} />}
      </s-stack>

      <s-stack direction="horizontal" gap="tight">
        <s-text>Role:</s-text>
        <s-select
          value={item.proposedRole}
          options={[{label:'Hero',value:'HERO'},{label:'Gallery',value:'GALLERY'}]}
          onChange={v => onDecide({ ...item, role: v, decision: 'CORRECTED' })}
        />
      </s-stack>

      <s-stack direction="horizontal" gap="tight" justify="end">
        <s-button variant="tertiary" tone="critical" onClick={() => onDecide({...item, decision:'REJECTED'})}>
          Reject
        </s-button>
        <s-button variant="primary" onClick={() => onDecide({...item, decision:'ACCEPTED'})}>
          Accept ✓
        </s-button>
      </s-stack>
    </s-stack>
  </s-stack>
</s-card>
```

`ColorSwatch` is a tiny custom WC: a filled square showing `hex` with the hex code as tooltip.

Optimistic UI: clicking Accept/Reject immediately removes the card with a fade-out; mutation runs in the background; rollback shows an inline error banner with a "retry" button if it fails.

---

## DropWizardHeader (shared component)

Persistent across the five wizard routes (Scope / Upload / Processing / Review / Summary). Renders a step list as a clickable breadcrumb-style stepper. The "enabled-up-to" index is derived from the Drop's current state — segments beyond it render disabled. See `app/components/DropWizardHeader.tsx` (#11).

```html
<s-stack direction="block" gap="small">
  <s-stack direction="inline" gap="small" alignItems="center">
    {STEP_ORDER.map((step, i) => {
      const isCurrent = step === currentStep;
      const isEnabled = i <= highestEnabledIndex(dropState);
      return isEnabled && !isCurrent
        ? <s-link key={step} href={hrefFor(step, dropId)}>{label(step)}</s-link>
        : <s-text key={step}
                  color={isCurrent ? undefined : 'subdued'}
                  aria-current={isCurrent ? 'step' : undefined}
                  aria-disabled={!isEnabled ? 'true' : undefined}>
            {label(step)}
          </s-text>;
    })}
  </s-stack>

  {/* Inline message when the route's loader passes backBlockedReason
      (Upload step refuses Back once any asset is UPLOADED). */}
  {backBlockedReason && (
    <s-banner tone="info"><s-paragraph>{backBlockedReason}</s-paragraph></s-banner>
  )}

  <Form method="post" action="/app/drops">
    <s-button type="submit" variant="secondary">Save and exit</s-button>
  </Form>
</s-stack>
```

Enabled-up-to per drop state:

| State        | Highest enabled step |
| ------------ | -------------------- |
| `DRAFT`      | Scope                |
| `SCOPED`     | Upload               |
| `UPLOADING`  | Processing           |
| `PROCESSING` | Review               |
| `COMPLETED`  | Summary              |
| `ARCHIVED`   | Summary (read-only)  |

Save-and-exit posts to `/app/drops` directly for `DRAFT`/`SCOPED`. The mid-upload confirmation modal lives in #17 and replaces this form's action when an asset has begun uploading. There is no "← Back" button on the Scope step (it's step 1); for Upload and beyond, the route guards Back-navigation when assets have been uploaded (#12 enforces, this header just renders the inline message when present).

---

## Settings Page — `/app/settings`

Standard form layout, three stacked `<s-card heading="...">` sections:

1. **Brand Canvas** — `<s-color-picker>` for hex (default `#FFFFFF`), or `<s-file-picker>` for texture upload (single file). Preview of canvas displayed to the right.
2. **Plan & Billing** — current plan, credit balance with progress bar (used / allotment), period start/end, change plan CTA, "Activate plan now" CTA during trial. Real-time overage section below when overage > 0.
3. **Color Library** — searchable list of `{Product, Color, Reference}` triples, edit-in-place per row, "Add reference" inline button per Color lacking one.

Plus a `<s-page-header>` containing two buttons: "Export my data" (triggers async export per Q62) and "Activity log" (drills into the AuditLog view).

---

## Resolved UI details

**Open Drop routing (Q84)**: smart per-state. UPLOADING→`/upload`, PROCESSING→`/processing`, REVIEW→`/review`. Auto-redirect when state advances mid-view.

**Thumbnail sources (Q85)**:
- Upload step: local `URL.createObjectURL(file)` blob (free, instant).
- Processing screen: raw R2 signed URL initially. When the SSE `bg_removed` event arrives for an asset, the client swaps to the processed R2 signed URL. Signed URLs use 1h TTL; refreshed via `/app/api/asset/:id/thumb-url` if needed.

**Save-and-exit during upload (Q86)**: confirm modal when in-flight (12 uploading) or pending (47 not started). Choices: "Wait for uploads" (waits for in-flight to finish, deletes pending Asset rows) or "Exit and discard pending". In-flight uploads are never aborted (wasted bandwidth + potential partial R2 objects).

**Color swatch in Review Queue dropdown (Q87)**: swatch beside every option (`▣ Sage` with reference hex). Colors without reference show `▢` placeholder. Chosen-value trigger also shows the swatch beside the label. Drives the moat (ADR-0002) at its highest-leverage moment.
