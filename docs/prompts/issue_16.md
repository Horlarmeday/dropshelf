You are implementing GitHub issue #16 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the live-progress layer** — the seam between the worker pipeline (which already runs end-to-end via #13/#14/#15) and the merchant's browser. After this slice, a merchant on `/app/drops/:dropId/processing` watches photos move through the pipeline in real time: overall progress, per-stage bars, a virtualized thumbnail grid whose cells flip from raw to processed as `bg_removed` events arrive. **The Pipeline Progress Event Bus you build here is what every worker stage already emits into** — `worker/lib/events.ts` is a no-op stub today, deliberately placed by #13 so this issue can drop in a real pub/sub without re-plumbing a single handler. Get the event-bus contract and the SSE endpoint right; the worker side already calls `emit(...)` at every transition.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:test-after` and `tdd:integration-first` workflow sections.** This issue is `tdd:test-after` for the UI (build first, lock behavior after the shape stabilizes, surface the verification gaps you can't automate) with `tdd:integration-first` *underneath* for the event bus and SSE endpoint (write those tests first, real Postgres + Redis).
2. The issue: run `gh issue view 16 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` names the test files (`app/lib/events/__tests__/bus.test.ts`, `app/routes/__tests__/api.drops.events.test.ts`) and the key-case list, and explicitly calls out the **UI verification gap** (reconnect indicator, virtualized grid, per-stage bars, thumbnail-switch animation, the email-me click — all human-verified).
3. The blocker: `gh issue view 13 -R Horlarmeday/dropshelf` and `docs/prompts/issue_13.md`. **#13 must be merged** (it is). #13 emits progress events through `worker/lib/events.ts` precisely so #16 can subscribe. Read #13's "Pipeline progress events" scope note and its keystone test's event-bus assertion.
4. `worker/lib/events.ts` — **the seam you replace.** Read it in full. Today:
   ```ts
   export interface PipelineEvent {
     type: "asset.bg-removal.started" | "asset.bg-removal.completed" | "asset.safety.rejected"
         | "asset.classify.started" | "asset.classify.completed"
         | "asset.bind-shopify.started" | "asset.bind-shopify.completed" | "asset.failed";
     shopId: string; dropId: string; assetId: string; attempt: number;
     payload?: Record<string, unknown>;
   }
   export function emit(_event: PipelineEvent): void { /* no-op until #16 */ }
   ```
   Every worker handler already calls `emit(...)` with these exact event types. **Your job:** make `emit` publish to the real bus (Redis pub/sub keyed by `dropId`) WITHOUT changing the `PipelineEvent` shape or the call sites. The handlers stay untouched.
5. The worker call sites (read to confirm what's emitted and when — do NOT modify them):
   - `worker/queues/bg-removal.ts` — emits `asset.bg-removal.started`, `asset.safety.rejected` (with `payload.reason`), `asset.bg-removal.completed`, `asset.failed` (with `payload.stage`, `payload.reason`).
   - `worker/queues/classify.ts` — emits `asset.classify.started`, `asset.classify.completed` (with `payload.reviewState`, `payload.confidence`), `asset.failed`.
   - `worker/queues/bind-shopify.ts` — emits `asset.bind-shopify.started`, `asset.bind-shopify.completed`, `asset.failed`.
   - Note: there is **no `drop_state` event emitted yet.** The PRD/issue want `{type: 'drop_state', state}` on Drop transitions. The Drop transition happens inside `worker/lib/maybeCompleteDrop.ts` (PROCESSING → COMPLETED). **You add a `drop_state` emit there** — that's the one worker-side addition this issue makes (flag it in the PR; it's additive and doesn't change the completion logic).
6. `docs/prd-mvp.md`:
   - §"Modules to build → Pipeline Progress Event Bus" — "internal pub/sub between worker job completion and the SSE endpoint. Worker publishes per-asset state-change events keyed by `dropId`; web subscribes per Drop via the SSE channel."
   - §"Modules to build → SSE Progress Channel" — "`/app/api/drops/:dropId/events` server endpoint streaming the event bus to the browser. Native `EventSource` on the client."
   - §"Modules to build → Processing View" — "overall + per-stage progress, virtualized thumbnail grid (only visible cells in DOM, batched SSE updates every 250ms), reconnect indicator, 'email me when done' affordance. Thumbnail source switches from raw R2 to processed R2 per-photo as `bg_removed` events arrive."
   - §"API contracts (internal)" — **the wire contract:** `/app/api/drops/:dropId/events` is `text/event-stream`; each event is `{type: 'asset_update', assetId, pipelineStatus, processedUrl?}` OR `{type: 'drop_state', state}`. **Note the naming gap:** the *internal* `PipelineEvent` type uses `asset.bg-removal.completed` etc.; the *wire* event the browser consumes is `{type: 'asset_update', assetId, pipelineStatus, processedUrl?}`. The SSE endpoint is the **translation layer** — it maps internal bus events → the wire shape the browser expects. Document this mapping table explicitly.
   - §"Thumbnail strategy" (the "Open Drop routing" + thumbnail section near the wireframes refs): raw R2 signed URL initially; swap to processed R2 signed URL when the `bg_removed` event arrives; 1h TTL; refreshed via `/app/api/asset/:id/thumb-url`.
7. `docs/wireframes.md` §4 "Processing Screen — `/app/drops/:dropId/processing`" (lines ~389–469). **This is the layout spec.** Read the ASCII layout, the component tree (`<s-page>`, `DropWizardHeader`, the overall-progress `<s-card>`, the per-stage `StageRow`s, `VirtualizedThumbGrid`, the pending-review `<s-banner>`), and the note: "SSE subscription happens at the page level via `useEventSource('/app/drops/:dropId/events')`. Reconnects automatically; surfaces a subtle 'Reconnecting…' banner if disconnected for >3 sec." Match this layout.
8. `docs/microcopy.md` — pull the exact strings for the processing screen (headline, ETA, stage labels "Background removal" / "Matching to variants" / "Uploading to Shopify", "Email me when done", the "N photos need your review when processing completes" banner). Use the documented copy; don't invent.
9. `docs/adr/0005-polaris-web-components-only.md` — **Polaris Web Components (`<s-*>`) only. Polaris React is forbidden.** React renders the host elements but does not own the design system. The progress bars are `<s-progress-bar>`, cards are `<s-card>`, banners `<s-banner>`, buttons `<s-button>`. No `@shopify/polaris` React import anywhere.
10. `docs/data-model.md`:
    - `Asset.pipelineStatus` enum (the per-asset states the grid renders) and `Asset.r2KeyRaw` / `Asset.r2KeyProcessed`.
    - `Binding.reviewState` enum — `PENDING_REVIEW` drives the "N photos need your review" banner count.
    - **`Drop.emailWhenDone` does NOT exist yet.** This issue **adds the field** (`Boolean @default(false)`) via a Prisma migration (follow `docs/migration-discipline.md`). The "Email me when done" button toggles it; the actual email send is a later slice.
11. `app/routes/app.drops.new.upload.tsx` — the prior wizard step. **Read how it's structured** (loader, the `<s-page>` + `DropWizardHeader` usage, how it talks to the API routes, how it renders thumbnails from local blob URLs). The processing screen is the next wizard step and must match the established RR7 + Polaris WC patterns. Note: the upload screen uses local `URL.createObjectURL` blobs; the processing screen replaces those with **raw R2 signed URLs**, then swaps to **processed R2 signed URLs** on `bg_removed`.
12. `app/components/DropWizardHeader.tsx` — the shared stepper. The processing screen renders it with `currentStep="processing"`. Read its props.
13. `app/routes/app.api.drops.$dropId.process.tsx` — the existing "Process N photos" action that flips the Drop UPLOADING → PROCESSING. The processing screen is where the merchant lands after this. There is **no processing-screen route yet** — only this API action. You create `app/routes/app.drops.new.$dropId.processing.tsx` (confirm the exact fs-routes filename against the wizard's nesting convention — the wizard uses `app.drops.new.scope.tsx`, `app.drops.new.upload.tsx`; the processing step is `/app/drops/:dropId/processing`, so the filename is likely `app.drops.$dropId.processing.tsx` or nested under `new` — **check the route map and the smart-routing in `app.drops._index.tsx` / the wizard header to match the URL the rest of the app links to**). Beware the fs-routes parent-loader-bounce trap noted in project memory (`app.drops.new_.tsx` exists with a trailing `_` to escape a redirecting parent layout) — verify the processing route doesn't get bounced by a parent loader.
14. `app/routes/app.api.asset.$id.thumb-url.ts` — the existing signed-URL refresh endpoint (#5). The grid uses this to refresh a thumbnail when an SSE-provided URL has expired (1h TTL). Read its JSON contract `{ url, expiresAt }`.
15. `app/lib/queues.ts` — `buildRedisConnection(override?)`. **Reuse this for the pub/sub Redis client.** The bus needs its own Redis connection (a subscriber connection is dedicated — IORedis enters subscriber mode and can't run normal commands). Build a publisher connection in the worker (`emit` publishes) and a subscriber connection per SSE request (the endpoint subscribes). Mind the BullMQ comment in this file: don't share a blocking connection; the bus connections are separate from BullMQ's.
16. `app/lib/r2/storage.ts` — `signGet(key, { ttlSeconds })`. The SSE endpoint (or the loader) mints the raw/processed signed URLs for thumbnails. 1h TTL per PRD.
17. `docs/migration-discipline.md` — the migration rules for adding `Drop.emailWhenDone`. Follow it exactly (naming, reversibility, no destructive ops).
18. `package.json` — confirm the stack: React 18, React Router 7, no virtualization library yet. The wireframe suggests `react-virtuoso` **or** a hand-rolled IntersectionObserver for `VirtualizedThumbGrid`. Pick one (document the trade-off; hand-rolled avoids a dep, `react-virtuoso` is battle-tested). The project uses **`pnpm`** — add deps with `pnpm add` if you choose a library.
19. Prior SSE art: there is **none yet** (`grep -rn "EventSource\|text/event-stream" app/` returns nothing). You establish the pattern: a `useEventSource` client hook, the server `text/event-stream` loader, the batching store. Establish it cleanly — later real-time surfaces will copy it.

## Band

Issue #16 is labeled `tdd:test-after` (UI) with `tdd:integration-first` underneath for the SSE endpoint and event bus. Follow both workflows in `AGENTS.md`:

- **`tdd:integration-first` — event bus** (`app/lib/events/__tests__/bus.test.ts`, write first). The bus is small pub/sub with deterministic semantics. Real Redis. Assert: publish on `dropId` channel → matching subscriber receives the typed event; non-matching `dropId` subscriber does not; ordering preserved.
- **`tdd:integration-first` — SSE endpoint** (`app/routes/__tests__/api.drops.events.test.ts`, write first). Drive it with a streaming HTTP client. Assert: streams events in order; auth-gates (rejects no-session / wrong-shop); maps internal events → wire shape; resumes sanely after reconnect (last-event-id or full-state refresh).
- **`tdd:test-after` — the processing screen UI.** Build it to match the wireframe; verify manually. The virtualized grid, per-stage bars, reconnect indicator, and thumbnail-switch animation have **no automated tests** — you must surface them as explicit human-verification items in the PR (per the issue's "Verification gap (UI)").
- The keystone tracer (`worker/__tests__/pipeline-tracer.integration.test.ts`) must stay green — it asserts events fire on the bus; confirm your real `emit` doesn't break it (it asserts the in-process emit; if you move to Redis pub/sub, ensure the test's bus subscription still works — see "When you're stuck").

## Scope of this issue (don't exceed it)

What's in scope:

**Pipeline Progress Event Bus** at `app/lib/events/bus.ts` (and replace `worker/lib/events.ts`'s no-op `emit`):

- A typed pub/sub over Redis, keyed by `dropId`. Channel name: `drop:events:<dropId>`.
- `publish(event: PipelineEvent): Promise<void>` — serializes the event, `PUBLISH`es to the drop's channel. The worker's `emit(...)` delegates here (keep the synchronous `emit` signature the handlers call — fire-and-forget the publish; do NOT make handlers await it, matching the current no-op's void return).
- `subscribe(dropId, onEvent): Promise<() => Promise<void>>` — opens a dedicated subscriber connection, `SUBSCRIBE`s to the drop's channel, calls `onEvent(parsed)` per message; returns an unsubscribe/close function. Used by the SSE endpoint.
- Add a `drop_state` event variant to `PipelineEvent` (e.g. `type: "drop.state"`, `payload: { state }`) and emit it from `worker/lib/maybeCompleteDrop.ts` when the Drop transitions to COMPLETED. **This is the only worker-side logic addition.**
- The `PipelineEvent` *asset* types stay byte-for-byte identical so the existing emit call sites compile unchanged.

**SSE endpoint** at `app/routes/app.api.drops.$dropId.events.tsx` (or `.ts`):

- A RR7 loader returning a `text/event-stream` `Response` with a `ReadableStream`.
- **Auth-gated:** `authenticate.admin(request)`; resolve the session's shop; confirm the shop owns the Drop (`Drop.shopId` matches the shop's `id`). Reject otherwise (404, don't leak existence to other shops — mirror `thumb-url.ts`).
- Subscribes to the bus for `:dropId`; for each internal `PipelineEvent`, **translate to the wire shape** and write an SSE frame:
  - asset events → `{ type: 'asset_update', assetId, pipelineStatus, processedUrl? }`. Derive `pipelineStatus` from the internal event type (the mapping table — e.g. `asset.bg-removal.completed` → `BG_REMOVED`; `asset.classify.completed` → `CLASSIFIED`; `asset.bind-shopify.completed` → `BOUND`; `asset.safety.rejected` → `REJECTED`; `asset.failed` → `FAILED`; the `*.started` events → the in-progress status). Include `processedUrl` (a freshly signed processed-R2 URL) on the `bg_removed`/`BG_REMOVED` event so the client can swap the thumbnail.
  - `drop.state` → `{ type: 'drop_state', state }`.
- **Initial full-state frame on connect:** on subscribe, immediately send the current snapshot (each asset's `pipelineStatus` + raw/processed signed URLs + the Drop state) so a reconnecting client resynchronizes without missing events. This is the "reconnect resumes from a sane point — full state refresh" requirement. (Last-Event-ID is acceptable too; full-state refresh is simpler and the issue allows either — pick one, document.)
- Set the right headers: `Content-Type: text/event-stream`, `Cache-Control: no-store`, `Connection: keep-alive`. Send periodic heartbeat comments (`: ping\n\n`) to keep the connection alive through proxies.
- Clean up the subscriber connection on stream cancel/close (no leaked Redis connections per disconnected browser).

**`useEventSource` client hook** at `app/hooks/useEventSource.ts` (or `app/lib/sse/useEventSource.ts` — match the project's hook convention):

- Wraps native `EventSource`. Subscribes to `/app/drops/:dropId/events` (note: the EventSource URL is the embedded-app URL; confirm whether App Bridge / session-token affects EventSource auth — App Bridge fetch wrapping does NOT apply to `EventSource`, so the endpoint must auth via the embedded session cookie/token that the iframe already carries; **verify and document how the SSE request is authenticated** given it can't use the App Bridge `fetch`).
- Parses wire events; exposes them to the page.
- **Reconnect:** `EventSource` auto-reconnects on connection loss. Track connection state; expose `isReconnecting` that flips true only after the connection has been down for **>3 seconds** (debounced), false on reconnect — drives the subtle "Reconnecting…" banner.
- **250ms batching:** buffer incoming events and flush to the React store every 250ms (via `requestIdleCallback` or a 250ms interval) so the browser doesn't re-render per event. The wireframe's `applyEventsBatched250ms` / `onUpdate` is this.

**Processing screen route** at the wizard's processing step (confirm the exact fs-routes filename per point 13):

- Loader: auth + shop-ownership; fetch the Drop, its assets (id, pipelineStatus, r2KeyRaw, r2KeyProcessed), and the pending-review binding count. Mint initial signed thumbnail URLs (raw, or processed where available). Redirect per the smart-routing rules if the Drop isn't in PROCESSING (e.g. already COMPLETED → `/review` or `/summary`).
- Renders per the wireframe component tree:
  - `DropWizardHeader currentStep="processing"`.
  - Overall progress `<s-card>`: "N of M photos" headline (`<s-text variant="heading-xl">`), `<s-progress-bar size="large">`, ETA text. Compute "done" = assets at a terminal/late stage; compute ETA from throughput (document the formula; a simple linear estimate from elapsed + completed is fine).
  - Per-stage `<s-card heading="Pipeline stages">` with three `StageRow`s (label + `<s-progress-bar size="small">` + count): "Background removal" (count of assets past BG_REMOVING), "Matching to variants" (past CLASSIFYING), "Uploading to Shopify" (BOUND). Derive each count from the assets' `pipelineStatus`.
  - `VirtualizedThumbGrid`: only visible cells in DOM; 64px cells; subscribes to the batched SSE store; each cell shows the asset's thumbnail (raw → processed swap on `bg_removed`) and a per-stage status glyph (✓ done / ⚡ classifying / ☁ uploading per the legend).
  - "Email me when done" `<s-button slot="secondary-action">`: posts to a small action that toggles `Drop.emailWhenDone`. Optimistic toggle; reflect the persisted flag.
  - Pending-review `<s-banner tone="attention">`: "N photos need your review when processing completes." Shown only when `pendingReviewCount > 0`. The count updates live as `classify.completed` events with `reviewState: PENDING_REVIEW` arrive.
- Auto-redirect when the Drop advances to COMPLETED mid-view (the `drop_state` event → navigate to the next wizard step), per the wireframe's "Auto-redirect when state advances mid-view."

**`Drop.emailWhenDone` migration:**

- Add `emailWhenDone Boolean @default(false)` to the `Drop` model. Migration per `docs/migration-discipline.md`. A small action (e.g. `app/routes/app.api.drops.$dropId.email-when-done.tsx` or a resource route on the processing screen) toggles it. Auth + shop-ownership gated. **The email send is NOT in this issue** — only the flag.

**Test files:**

- `app/lib/events/__tests__/bus.test.ts` (integration, real Redis — write first).
- `app/routes/__tests__/api.drops.events.test.ts` (integration — write first).
- Processing screen UI: no automated tests; manual verification documented in the PR.

What's NOT in scope:

- The actual "when done" email send — a later emails slice (you set the flag; nothing sends).
- The Review Queue screen/flow — #18 (you only render the pending-review *count banner* + the redirect on completion).
- Real AI providers — #15 (the screen works against `AI_PROVIDER=mock`; the smoke test uses mocks).
- The Summary screen — a later wizard slice.
- Changing any worker handler's control flow — you only replace `emit`'s body (bus publish) and add the one `drop_state` emit in `maybeCompleteDrop.ts`.
- Persisting a per-asset status history table — derive progress from `Asset.pipelineStatus` + live events; no new history table.
- ETA accuracy beyond a simple linear estimate — a rough ETA is fine at MVP; don't over-engineer.

If you find yourself sending an email, building the Review Queue, wiring real providers, or editing a handler's branch logic, stop. **This issue is "event bus + SSE endpoint + processing screen + emailWhenDone flag" — nothing else.**

## Test cases — explicit, PRD/issue-derived

### Event bus (`app/lib/events/__tests__/bus.test.ts`) — integration, real Redis, write first

- `publish({type:'asset.bg-removal.completed', dropId:'d1', assetId:'a1', shopId:'s1', attempt:0})` → a subscriber on `d1` receives the parsed event with all fields intact.
- A subscriber on `d2` does NOT receive a `d1` event (per-`dropId` channel isolation).
- Multiple events published in order arrive in order on the subscriber.
- `drop.state` event publishes and is received with its `payload.state`.
- The unsubscribe function closes the subscriber connection (no leak; assert the connection is closed / no further events delivered).
- The worker's `emit(...)` (now delegating to `publish`) is fire-and-forget: it returns `void` synchronously and does not throw if Redis is briefly unavailable (it logs, doesn't crash the handler).

### SSE endpoint (`app/routes/__tests__/api.drops.events.test.ts`) — integration

- **Auth: no session → rejected.** Request without a valid admin session → 401/redirect (per `authenticate.admin`).
- **Auth: wrong shop → 404.** Session for shop B requests shop A's Drop → 404 (no existence leak).
- **Streams events in order:** subscribe via a streaming client; publish three bus events for the Drop; assert the SSE frames arrive in order, each translated to the wire shape (`asset_update` with the mapped `pipelineStatus`).
- **Initial full-state frame:** on connect, the first frame(s) carry the current snapshot of every asset's `pipelineStatus` + a `drop_state`. (Or Last-Event-ID resume — assert whichever you implemented.)
- **`bg_removed` carries `processedUrl`:** publish an `asset.bg-removal.completed` → the wire `asset_update` frame includes a signed `processedUrl`.
- **`drop_state` translation:** publish `drop.state` → wire frame `{type:'drop_state', state}`.
- **Reconnect resumes sanely:** simulate a disconnect + reconnect; assert the client receives a full-state refresh (or resumes from last-event-id) without missing the terminal state.
- **Heartbeat:** assert periodic `:` comment frames keep the stream open.
- **Cleanup on cancel:** cancel the stream; assert the bus subscriber connection is closed.

### Processing screen — manual verification (documented, not automated)

Per the issue's "Verification gap (UI)", these are human-verified and listed in the PR:
- "Reconnecting…" banner appears only after >3s disconnect, disappears on reconnect.
- Virtualized grid: only visible cells in the DOM (inspect element count on a 200-photo Drop).
- Per-stage bars advance correctly as events arrive.
- Thumbnail switches from raw → processed when the `bg_removed` event lands (visible swap).
- "Email me when done" click toggles the flag (verify `Drop.emailWhenDone` in Postgres) — the click itself is human-verified; the flag write can be integration-tested.
- Pending-review banner shows the right count and updates live.

### Smoke test (issue acceptance criterion)

- Simulate a 10-photo Drop with `AI_PROVIDER=mock`; open the processing screen; observe progress reach 100% with **no console errors**, the grid fully resolving, the Drop auto-advancing on completion.

### Cross-cutting

- No `console.log` in the bus, endpoint, hook, or screen.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- Polaris Web Components only — grep for forbidden React Polaris: `grep -rn "@shopify/polaris" app/` returns nothing.
- The `PipelineEvent` asset-event types are unchanged (the worker call sites compile without edits). Grep: confirm `worker/queues/*.ts` are untouched except none — they should not appear in the diff.
- `AI_PROVIDER` not read anywhere in this issue's code (UI/SSE are provider-agnostic).

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`.
- Polaris Web Components (`<s-*>`) only; Polaris React forbidden (ADR 0005). React renders host elements only.
- The SSE endpoint is a standard RR7 loader returning a streamed `Response`. No Express, no custom server — works within the React Router server.
- Redis pub/sub uses `buildRedisConnection()` from `app/lib/queues.ts`; subscriber connections are dedicated (IORedis subscriber-mode constraint) and separate from BullMQ's blocking connections.
- The 250ms batching is a hard requirement (PRD + issue) — no per-event re-render.
- Migrations follow `docs/migration-discipline.md`.
- `pnpm` is the package manager.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-16-sse-progress-channel-processing-screen`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "SSE progress channel + processing screen (live progress, per-stage bars, virtualized grid) (#16)" --body-file <path-to-pr-body>`. The PR body must include `Closes #16`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/events/__tests__/bus.test.ts` — every bus case passes (real Redis).
2. `pnpm test:integration app/routes/__tests__/api.drops.events.test.ts` — every SSE-endpoint case passes.
3. `pnpm test:integration worker/__tests__/pipeline-tracer.integration.test.ts` — the keystone tracer still passes (the real `emit`/bus didn't break it).
4. `pnpm test:integration` — full integration suite green; nothing else broke.
5. `pnpm test:unit` — full unit suite green.
6. `pnpm typecheck` — clean (note: `react-router typegen` runs first; the new route's types resolve).
7. `pnpm lint` — passes; no `console.log`.
8. **Migration applies cleanly:** `pnpm prisma migrate deploy` (or the dev equivalent) adds `Drop.emailWhenDone` without data loss; `pnpm prisma migrate status` is clean.
9. **Live smoke (HITL — the issue's acceptance criterion):**
   - Boot web + worker with `AI_PROVIDER=mock`.
   - Create a Drop, scope it, upload 10 photos, click "Process N photos".
   - Land on `/app/drops/:dropId/processing`. Observe with your own eyes:
     - Overall "N of M photos" + progress bar climbing to 100%.
     - Three per-stage bars advancing (bg-removal → classify → bind).
     - The thumbnail grid rendering; cells flipping raw → processed as `bg_removed` events arrive.
     - The grid is virtualized (DevTools: only visible cells in the DOM).
     - **Zero console errors.**
     - On completion, the Drop auto-advances (redirect to review/summary).
   - Capture a screen recording or screenshots; paste in PR.
10. **Reconnect smoke (HITL):** kill the worker/Redis-pubsub or throttle the network for >3s; observe the "Reconnecting…" banner appear; restore; observe it disappear and the grid resync (full-state refresh shows the current state, no missed terminal events).
11. **Email-me-when-done (HITL + integration):** click the button; query Postgres → `Drop.emailWhenDone = true`. (The flag write is integration-tested; the click is human-verified.)
12. **DOM-count check (HITL):** on a 200-photo Drop (seed one), confirm the virtualized grid keeps the DOM node count bounded (not 200 cells in the DOM at once).
13. Greps (must all return nothing):
    - `grep -rn "@shopify/polaris" app/`
    - `grep -rn "console.log" app/lib/events/ app/routes/app.api.drops.\$dropId.events.* app/hooks/`
    - confirm `git diff --name-only` does NOT list `worker/queues/*.ts` (handlers untouched; only `worker/lib/events.ts` + `worker/lib/maybeCompleteDrop.ts` change worker-side).
14. **TDD discipline check:** git history shows `bus.test.ts` and `api.drops.events.test.ts` committed *before* their implementations, failing for the right reason first.

Document every check in the PR description with output. Numbers, not adjectives. For the UI items you can't automate, **state plainly that they were human-verified** (per `tdd:test-after` discipline) and paste the evidence (screenshots/recording).

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run a 10-photo Drop through `AI_PROVIDER=mock` and **watch with your own eyes** the processing screen climb to 100% with no console errors?
- Did you see at least one thumbnail visibly swap from raw to processed when its `bg_removed` event arrived?
- Did you confirm the per-stage bars advance independently (bg-removal ahead of classify ahead of bind)?
- Did you force a >3s disconnect and watch the "Reconnecting…" banner appear, then disappear on reconnect, with the grid resyncing to current state?
- Did you click "Email me when done" and confirm `Drop.emailWhenDone = true` in Postgres?
- Did you confirm the virtualized grid keeps the DOM bounded on a large Drop (not all cells mounted)?
- Did you confirm the keystone tracer test still passes — proving the real bus `emit` didn't break the worker's event emission?
- Did you confirm `git diff` shows the worker queue handlers untouched (only `events.ts` + `maybeCompleteDrop.ts` worker-side)?
- Would you bet $100 that a merchant on this screen during a real Drop sees accurate live progress and never a stale or stuck bar?

**This issue is the merchant's live window into the pipeline.** If the bus drops events, the bar sticks. If reconnect doesn't resync, a backgrounded tab shows stale state forever. If the grid isn't virtualized, a 200-photo Drop janks the browser. No "should work" claims — watch it run.

## Deliverables

- A PR titled `SSE progress channel + processing screen (live progress, per-stage bars, virtualized grid) (#16)` targeting `main` from the `issue-16-sse-progress-channel-processing-screen` branch.
- Files added/changed:
  - `app/lib/events/bus.ts` — the Redis pub/sub bus (`publish`, `subscribe`, channel scheme).
  - `worker/lib/events.ts` — `emit` now delegates to `publish` (fire-and-forget); `PipelineEvent` extended with the `drop.state` variant; **asset types unchanged**.
  - `worker/lib/maybeCompleteDrop.ts` — emits `drop.state` on COMPLETED transition (the one worker-side logic addition).
  - `app/routes/app.api.drops.$dropId.events.tsx` — the SSE `text/event-stream` endpoint with auth-gate, internal→wire translation, initial full-state frame, heartbeat, cleanup.
  - `app/hooks/useEventSource.ts` — the client hook (subscribe, parse, reconnect-state, >3s debounce, 250ms batching).
  - the processing-screen route (exact filename per the wizard's fs-routes convention) — the full layout per the wireframe.
  - `app/components/VirtualizedThumbGrid.tsx` — the virtualized grid (react-virtuoso or hand-rolled).
  - `app/components/StageRow.tsx` — the per-stage progress row.
  - the email-when-done toggle action route.
  - `prisma/schema.prisma` + a migration — `Drop.emailWhenDone Boolean @default(false)`.
  - `app/lib/events/__tests__/bus.test.ts`, `app/routes/__tests__/api.drops.events.test.ts`.
- PR body that includes:
  - Verification command output (items 1–14).
  - The internal-`PipelineEvent` → wire-event mapping table (every internal type → `{asset_update, pipelineStatus}` or `{drop_state, state}`), including which event carries `processedUrl`.
  - The reconnect strategy chosen (full-state refresh vs Last-Event-ID) and why.
  - How the SSE request is authenticated given `EventSource` can't use the App Bridge `fetch` wrapper.
  - The 250ms batching mechanism (requestIdleCallback vs interval) and how it avoids per-event re-render.
  - The virtualization choice (library vs hand-rolled) and the DOM-bound evidence.
  - The ETA formula.
  - The Redis connection model (publisher in worker, dedicated subscriber per SSE request, cleanup on disconnect).
  - The `Drop.emailWhenDone` migration (per migration-discipline) and that the email send is deferred.
  - The exact processing-screen route filename and confirmation it isn't bounced by a parent loader (the fs-routes trap).
  - The human-verified UI evidence (screenshots/recording): progress to 100%, thumbnail swap, reconnect banner, virtualized DOM count.
- Issue #16's acceptance criteria checkboxes ticked.

## When you're stuck

- The keystone tracer asserts events fire on the bus, but it ran against the in-process no-op stub → with a real Redis pub/sub, the tracer's subscription must use the same `subscribe(dropId, ...)` API. Confirm whether #13's test subscribes via `worker/lib/events.ts` directly or via an in-memory capture. If it captured the in-process emit, refactor `emit` so it both publishes to Redis AND (in test) is observable — e.g. `publish` is the seam the test subscribes to via a real Redis subscriber. Keep the tracer green; flag any test refactor in the PR.
- IORedis subscriber mode → a connection that has `SUBSCRIBE`d can't issue normal commands. Use `buildRedisConnection()` to make a **dedicated** subscriber per SSE request; the publisher (worker) uses its own connection. Never reuse a BullMQ connection.
- RR7 streamed `Response` → return `new Response(readableStream, { headers })` from the loader. The `ReadableStream`'s `start(controller)` subscribes to the bus and `controller.enqueue(encoder.encode(frame))` per event; `cancel()` unsubscribes. Confirm the RR7 server flushes the stream (no buffering) — `Cache-Control: no-store` + chunked transfer.
- `EventSource` auth in an embedded Shopify app → `EventSource` sends cookies but can't add the App Bridge session-token header. The embedded app already carries a session via the cookie the iframe holds; `authenticate.admin` should resolve it. **Verify against a real dev store** — if cookie-based auth fails for the SSE request, document the workaround (e.g. pass a short-lived token as a query param the endpoint validates, or rely on the same-origin embedded session). This is the riskiest unknown — test it early on a real store.
- The fs-routes filename for `/app/drops/:dropId/processing` → check the existing wizard routes (`app.drops.new.scope.tsx`, `app.drops.new.upload.tsx`, `app.drops.new_.tsx`) and the smart-routing in `app.drops._index.tsx` / `DropWizardHeader` to see the exact URL the app links to. Match that URL. Watch the parent-loader-bounce trap (project memory: `app.drops.new_.tsx` uses a trailing `_` to escape a redirecting parent layout) — if a parent layout loader redirects, your processing route needs the same escape.
- The thumbnail raw→processed swap → the SSE `asset_update` for `BG_REMOVED` carries a signed `processedUrl`; the grid cell swaps its `src`. If the URL expires (1h), fall back to `/app/api/asset/:id/thumb-url` to refresh.
- ETA computation → keep it simple: `(elapsedSeconds / completedCount) * remainingCount`. Guard the divide-by-zero before any asset completes (show "Estimating…").
- The `drop_state` emit in `maybeCompleteDrop` → emit AFTER the COMPLETED transition commits, so the wire `drop_state` reflects the persisted state. The client's auto-redirect keys off it.
- 250ms batching + React → accumulate events in a ref; on a 250ms tick, `setState` once with the merged map (assetId → latest status). The grid reads from this map; only changed cells re-render.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
   - The bus API (`publish`/`subscribe`, channel scheme) and how `emit` delegates fire-and-forget.
   - The `drop.state` event addition and where it's emitted.
   - The SSE endpoint flow (auth → subscribe → initial full-state → translate → stream → heartbeat → cleanup).
   - The internal→wire event mapping table.
   - The reconnect strategy (full-state vs last-event-id).
   - How the SSE request authenticates (the EventSource-vs-App-Bridge nuance) and your plan to verify it on a real store.
   - The 250ms batching mechanism.
   - The processing-screen layout components (overall card, stage rows, virtualized grid, banner, email button) mapped to the wireframe.
   - The virtualization choice.
   - The `Drop.emailWhenDone` migration + toggle action.
   - The exact processing-screen route filename and the parent-loader-bounce check.
   - The test plan: file list, case counts; and the explicit list of human-verified UI items.
   - Any PRD/wireframe/data-model ambiguity spotted and how you'll resolve it.
3. Wait for confirmation.
4. **Write `app/lib/events/__tests__/bus.test.ts` first.** Run it (failing — bus not built). Implement `app/lib/events/bus.ts` + wire `emit` to green, case by case. Confirm the keystone tracer still passes. Commit.
5. **Write `app/routes/__tests__/api.drops.events.test.ts`.** Run it (failing — endpoint not built). Implement the SSE endpoint to green, case by case. Commit per case.
6. Add the `drop.state` emit in `maybeCompleteDrop.ts`; cover it in the bus/SSE tests. Commit.
7. Add the `Drop.emailWhenDone` migration + the toggle action. Commit.
8. Build the `useEventSource` hook + the processing-screen route + `VirtualizedThumbGrid` + `StageRow` to match the wireframe. Commit.
9. **Verify the SSE auth on a real dev store early** (the riskiest unknown). Adjust if cookie auth doesn't carry; document.
10. Live smoke: 10-photo Drop with `AI_PROVIDER=mock`; watch it to 100%, zero console errors; reconnect test; email-me test; DOM-count test on a large Drop. Capture evidence.
11. Verify, open the PR with the human-verified UI evidence.
