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
    <s-button slot="primary-action" variant="primary" href="/app/drops/new/scope">
      New Drop
    </s-button>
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

## 2. Upload Step — `/app/drops/new/upload`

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

## 3. Processing Screen — `/app/drops/:dropId/processing`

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

## 4. Review Queue Screen — `/app/drops/:dropId/review`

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

Persistent across the four wizard routes. Renders a step list as a clickable breadcrumb-style stepper.

```html
<s-stack direction="horizontal" gap="tight" align="center">
  <s-button variant="tertiary" onClick={goBack}>← Back</s-button>
  <s-stack direction="horizontal" gap="tight">
    {steps.map((s, i) => (
      <StepSegment
        label={s.label}
        state={
          i < currentIdx ? 'done' :
          i === currentIdx ? 'active' :
          'future'
        }
        href={s.canNavigateBackTo ? s.path : undefined}
      />
    ))}
  </s-stack>
</s-stack>
```

`StepSegment` renders `● Label`, `✓ Label`, or `○ Label` with appropriate tone. Only past steps with `canNavigateBackTo` are interactive.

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
