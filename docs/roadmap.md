# DropShelf Roadmap

Post-MVP feature ideas captured from product discussions. The MVP scope is locked in [prd-mvp.md](./prd-mvp.md) — nothing here is committed work. Items move out of this file into issues only after the MVP ships and the relevant theme is prioritized.

Status legend: 🟢 strong candidate · 🟡 worth exploring · ⚪ parked

---

## Theme: External Asset Sources

The MVP assumes merchants drag a local folder into the upload step. Post-MVP, that becomes one of many sources behind a pluggable `AssetSource` adapter.

### 🟢 Cloud storage integrations (Dropbox, Google Drive)
Merchants pick files from their cloud storage instead of downloading-then-reuploading. Removes a major friction point for image-heavy catalogs where assets often originate in shared photographer folders.

**Scope:** Each provider needs its own OAuth flow, token refresh, file-picker UI, and rate-limit handling. Treat as a "Sources" feature surface, not a single upload tweak.

**Design implication for MVP:** When implementing the local-upload path, keep the boundary between "asset acquisition" and "pipeline ingestion" clean enough that a future adapter slots in without rewriting the wizard.

### 🟡 Watched folders / auto-import
Point DropShelf at a Drive/Dropbox folder; new files spawn a draft drop automatically. Strong fit for photographer + supplier handoff workflows.

### 🟡 Shared-folder collaboration
Agency or photographer drops files in the shared folder, merchant gets an "N new assets ready" notification in-app. Kills the email-the-zip workflow.

### ⚪ Versioned re-imports
Detect source-file changes upstream; offer diff + replace on the bound variant image.

---

## Theme: Smarter Asset Handling

Features that build on assets already in the pipeline.

### 🟢 Filename → variant matching
Parse SKUs / option values from filenames (e.g. `SKU-RED-L.jpg`) and auto-bind to the matching variant without VLM inference. Leverages the variant snapshot already captured in the Drop scope (issue #11). Cheaper and more deterministic than VLM for merchants with disciplined naming.

### 🟡 Enhanced AI metadata
The MVP already generates SEO alt-text alongside variant classification. Post-MVP could extend to suggested product descriptions, tag candidates, and category hints from the same vision pass.

### 🟡 Background removal / format normalization
Transform step in the pipeline (or Shopify CDN params) to stop merchants uploading 8MB PNGs. Reduces R2 spend and improves Shopify storefront performance.

---

## Theme: Catalog Scope Expansion

The MVP restricts Drop Scope to **draft** Shopify Products (see `CONTEXT.md` glossary, `prd-mvp.md` user stories 9 & 38, and Out-of-Scope §307). That's a deliberate safety posture — merchants finish their first Drop without ever fearing they broke their live storefront — not a technical limitation. The classification pipeline itself is product-status-agnostic.

### 🟡 Active products in Drop Scope
Allow merchants to nominate already-published Products into a Drop Scope for seasonal refreshes, rebrands, or cleaning up legacy catalog photos. Without this, merchants doing a refresh must either duplicate every active product into a draft or work outside DropShelf.

**Scope:** Feature-flagged opt-in mode (per-shop via the existing `FeatureFlag` table). When enabled, the scope picker exposes a status filter; selecting active products triggers an explicit "this will change images on your live storefront" confirmation before scope-lock. Consider a stage-vs-publish toggle so new bindings land as proposed changes the merchant reviews before they go live, mirroring the Review Queue pattern.

**Why not pre-MVP:**
- User story 38 explicitly promises drafts-remain-drafts; loosening it pre-MVP breaks the promise sheet the beta cohort was pitched on.
- The Day-90 activation metric (40% install → first completed Drop) depends on merchants trusting the tool with their first Drop. Drafts-only is the trust unlock.
- App Store reviewers are sensitive to apps that mutate live merchant data; a clean "drafts only at MVP" narrative is the easier first review.
- The code change is small (Resource Picker `query: "status:draft"` → status filter UI); the product surface around it (confirmation UX, microcopy, help-center articles, `products/update` webhook semantics during concurrent merchant edits) is not.

**Validation signal to escalate:** Repeated requests from real paying merchants describing seasonal/rebrand workflows — not hypothetical demand.

---

## Theme: Adjacent Source Types

Same `AssetSource` abstraction, different payload — extends DropShelf beyond images.

### ⚪ CSV / Google Sheet as a data source
Same adapter shape but for prices / inventory / metafields, not images. A drop becomes "sync these rows to these variants."

### ⚪ Webhook / Zapier-style triggers
"New row in Airtable → draft a drop." Positions DropShelf as a workflow hub, not just an uploader.

---

## AssetSource interface — design notes

If the cloud-sources work happens, the interface must accommodate:

- **Trigger modes:** both push (webhook) and pull (manual pick, polling).
- **Payload types:** binary assets *and* structured-data rows.
- **Change detection:** versioning hooks so re-imports and watched folders work without duplicate ingestion.

Sanity-check the interface against every 🟢 and 🟡 item above before locking it in.
