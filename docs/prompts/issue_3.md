You are implementing GitHub issue #3 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it, especially the `tdd:test-after` workflow and the "Branching & PR convention" section.
2. The issue: run `gh issue view 3 -R Horlarmeday/dropshelf`. Read the full body including the `## TDD plan` section.
3. `docs/wireframes.md` — the IA shell, top-nav, and Drops + Settings + Help structure are spec'd here. Match it.
4. `docs/microcopy.md` — every visible string in the shell (nav labels, empty states, helper text) follows this voice/style guide. No improvising copy.
5. `docs/adr/0005-*.md` (Polaris Web Components only; Polaris React forbidden). This is non-negotiable.
6. `docs/prd-mvp.md` — the "Web app surfaces" section names every route this shell needs to host.
7. Confirm issue #2 is merged. This issue depends on the RR7 template, Postgres datasource, and test harness being in place.

## Band

Issue #3 is labeled `tdd:test-after`. Follow the `tdd:test-after` workflow in `AGENTS.md`:
- Build the IA and routes first; iterate on layout against the wireframe.
- Tests cover non-trivial loader behavior, route-guarding, and auth redirects — NOT layout details.
- Manual verification is required. As an agent, you cannot click through a browser — surface a "needs human verification" checklist in the PR.

Read the issue's `## TDD plan` carefully — it names the test scope.

## Scope of this issue (don't exceed it)

What's in scope:
- Top-level information architecture: `/app/drops`, `/app/settings`, `/app/help` routes registered.
- A persistent shell layout (`app/routes/app.tsx` or RR7 equivalent) with top-nav linking the three sections. Active-route highlighting works.
- The Drops index route (`/app` and `/app/drops`) renders a placeholder empty state. The full Drops list lives in #20 — for #3 just stub a `<s-empty-state>` with the welcome CTA per the wireframe.
- Settings index route (`/app/settings`) with three placeholder `<s-card>` sections labeled "Brand Canvas", "Plan & Billing", "Color Library". Each contains a single placeholder line; the actual UIs live in #21, #22, #23.
- Help index route (`/app/help`) with placeholder content; the form lives in #31.
- Polaris Web Components (`<s-*>`) **only**. If the RR7 template ships with Polaris React imports (`@shopify/polaris`), remove them as part of this issue and replace any default scaffolding with Polaris WC equivalents. This is the issue that locks down the no-Polaris-React rule.
- App Bridge integration enough for embedded session auth to work (the template handles most of this; verify it still works after the Polaris React rip-out).
- Auth-guarded routes: unauthenticated requests to `/app/*` redirect through the Shopify auth flow.
- A small integration test at `app/routes/__tests__/app-shell.test.ts` covering:
  - Loader returns shop context when authenticated.
  - Unauthenticated request triggers the redirect (assert on the response status/location).
  - Each of the three top-nav routes resolves without error.
- Add a `.cursorrules` / `.continue` / lint-rule equivalent that bans `@shopify/polaris` imports. Pick the enforcement that matches the editor/toolchain the project uses. Document the choice.

What's NOT in scope:
- The Drops list table, in-progress cards, smart routing — that's #20.
- Brand Canvas, Plan & Billing, Color Library UIs — that's #21, #22, #23.
- The Help form with auto-attached context — that's #31.
- The wizard step routes (`/scope`, `/upload`, `/:dropId/processing`, etc.) — those land in their respective issues (#11, #12, #16, #18, #20).
- New Drop CTA wiring beyond a `<s-button>` that links to `/app/drops/new` (the route can 404 for now; #11 brings it online).
- Any worker/queue/Prisma work.

If you find yourself building actual feature surfaces, stop. This is the shell only.

## Stack constraints (from AGENTS.md and the ADRs)

- TypeScript throughout.
- **Polaris Web Components only.** Every `<s-*>` element. No `<Page>`, `<Card>`, `<Button>` from `@shopify/polaris`. ADR 0005 is mandatory.
- React renders the host elements (`<s-button>`, `<s-card>`, etc.) but does not own the design system.
- If a Polaris WC element doesn't exist for something you need, build a small custom Web Component — do not import from Polaris React as a workaround.
- React Router 7 conventions only. No `react-router-dom@6` patterns.
- All visible strings go through the i18n scaffold key system from PRD §"Cross-cutting → i18n Scaffold". For this issue you can use English-only bundles, but every string must be keyed (no inline literals in JSX).

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-3-foundation-polaris-web-components-shell-ia-drops-settings-help`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Foundation: Polaris Web Components shell + IA (Drops + Settings + Help) (#3)" --body-file <path-to-pr-body>`. The PR body must include `Closes #3`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm install` and `pnpm dev` boot the app without errors.
2. Hitting `/app` while unauthenticated triggers the Shopify auth flow (redirect observed).
3. After auth, `/app/drops`, `/app/settings`, `/app/help` all render their placeholder content with the top-nav visible.
4. Active-route highlighting: clicking between the three nav items updates the active state correctly.
5. `grep -r "@shopify/polaris" app/` returns zero results (only Polaris WC via `<s-*>` is allowed).
6. The lint/editor rule banning Polaris React imports fires on a planted `import { Card } from '@shopify/polaris'`.
7. `pnpm test:integration` — the app-shell tests pass.
8. `pnpm test:unit` still passes; lint passes; planted `console.log` is caught.
9. i18n keys: every visible string is referenced via the key system; `grep -rE ">[A-Z][a-z]+ [A-Z]?[a-z]" app/routes/` returns no inline literal sentences (or you've justified each exception in the PR).

**Verification gap (must surface in the PR):** as an agent you cannot click through the shell in a browser. List exactly what a human needs to click:
- Visit `/app` → confirm auth redirect.
- After auth: confirm top-nav renders with three items.
- Click each nav item: confirm the active highlight moves.
- Confirm Polaris WC styling looks correct (no unstyled-element flash).
- Confirm the page renders correctly in the Shopify Admin iframe (not just standalone).

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did you run every command above?
- Did you confirm Polaris React is fully ripped out (grep clean)?
- Did you surface the human click-through checklist in the PR?
- Would you bet $100 that the next agent picking up #20 (Drops list) can register routes against this shell without re-architecting it?

No "should work" claims for the parts you can verify. For the parts you cannot (browser interaction in the embedded iframe), explicitly say so.

## Deliverables

- A PR titled `Foundation: Polaris Web Components shell + IA (Drops + Settings + Help) (#3)` targeting `main` from the `issue-3-foundation-polaris-web-components-shell-ia-drops-settings-help` branch.
- Files added/changed:
  - `app/routes/app.tsx` (shell layout) and the three placeholder child routes.
  - i18n bundles with the keys for nav labels and placeholder copy.
  - The integration test at `app/routes/__tests__/app-shell.test.ts`.
  - The lint/editor rule banning Polaris React imports.
  - Removal of every Polaris React import inherited from the template.
- PR body that includes:
  - Verification command output (items 1–9).
  - The human click-through checklist (verification gap).
  - The choice of lint/editor enforcement for the no-Polaris-React rule.
  - Any wireframe deviations (with reasoning).
- Issue #3's acceptance criteria checkboxes ticked.

## When you're stuck

- The wireframe shows a component that doesn't exist in Polaris WC → build a small custom Web Component in `app/components/web-components/`. Do not reach for Polaris React.
- The RR7 template uses Polaris React deeply for an auth or error boundary → replace it with WC equivalents. If genuinely blocked, comment on the issue and propose a custom WC solution — do not silently keep the Polaris React import.
- A microcopy string you need isn't in `docs/microcopy.md` → comment on the issue, do not improvise.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 6–10 bullets:
   - The route tree you'll register.
   - Every place Polaris React currently lives in the template (from the grep).
   - Your i18n key plan.
   - The lint/editor enforcement choice.
   - The exact tests you'll write.
3. Wait for confirmation.
4. Implement, verify, open the PR.
