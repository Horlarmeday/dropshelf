You are implementing GitHub issue #4 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it, especially the `tdd:none` workflow and the "Branching & PR convention" section.
2. The issue: run `gh issue view 4 -R Horlarmeday/dropshelf`. Read the full body including the `## TDD plan` section.
3. `docs/adr/0006-*.md` (two Fly.io apps from a single Docker image) — **this is the foundational decision driving this issue**. Read it carefully.
4. `docs/prd-mvp.md` — the "Code organization" section, the "Backup & DR" section (Neon PITR config), and the "Observability & Cost" section (healthcheck endpoint).
5. Confirm issues #2 and #7 are merged. This issue deploys the web app (#2) and worker (#7) using the existing dev loop.

This issue is **HITL** — it requires Fly.io and Neon credentials. You cannot complete it solo without those secrets. Surface the credential list early in your plan summary.

## Band

Issue #4 is labeled `tdd:none`. Follow the `tdd:none` workflow in `AGENTS.md`:
- No unit tests on infrastructure.
- Verify by deploying and observing each component works end-to-end.
- HITL: secrets and account setup require the human.

## Scope of this issue (don't exceed it)

What's in scope:
- **Single Dockerfile** at the repo root. Multi-stage build:
  - Stage 1: install dependencies (`pnpm install --frozen-lockfile`).
  - Stage 2: build (TypeScript compile, RR7 build, Prisma generate).
  - Stage 3: production runtime (slim Node image, copy build artifacts + `node_modules` for prod-only deps).
  - The same image runs both web and worker — entrypoint is chosen by the Fly app, not the Dockerfile.
- **Two Fly.io app configs** (ADR 0006):
  - `fly.web.toml` — `dropshelf-web` app. Entrypoint: `pnpm start:web` (or equivalent). Exposes port 8080. Healthcheck on `/healthz`. Scales independently.
  - `fly.worker.toml` — `dropshelf-worker` app. Entrypoint: `pnpm start:worker`. No public ports. Healthcheck via internal mechanism (BullMQ worker readiness or a small HTTP server on a private port).
- `package.json` scripts: `start:web`, `start:worker`. Both run against the production build.
- Neon Postgres Pro tier with **7-day PITR** configured. Document the project ID and region in the PR.
- Connection pooling: web app uses Neon's pooled connection string (PgBouncer); worker uses the direct connection. Document the rationale.
- Secrets management via `fly secrets set` for each app. Document the full secret list:
  - `DATABASE_URL` (pooled for web; direct for worker)
  - `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`
  - `REDIS_URL` (Upstash or Fly Redis — pick one; document)
  - Anything else required by the app at runtime
- Both apps deploy successfully. Healthcheck endpoint returns 200 from both.
- Prisma migrations run automatically on web app boot (or as a one-shot release command — pick one, document). Worker does not run migrations.
- GitHub Actions deploy workflow on push to `main` (deploy both apps). Document the workflow in the PR.

What's NOT in scope:
- Sentry/Axiom integration — that's #32.
- Security tooling (Dependabot, Trivy, gitleaks) — that's #33.
- Schema changes — that's #6. The migrations that run on boot are whatever exists in `prisma/migrations/` from previous issues.
- Application logic. This issue is pure infra: package, ship, prove it boots.

If you find yourself writing app code, stop. This is deployment scaffolding only.

## Stack constraints (from AGENTS.md and ADRs)

- **Single Docker image, two Fly apps** (ADR 0006). Do not build two separate images. Do not deploy to a single Fly app with internal process splitting.
- Node version pinned in the Dockerfile (read `.nvmrc` or `package.json` engines field from #2; if absent, use the latest LTS and document).
- Postgres only — no SQLite, no MySQL.
- Use the same Docker registry Fly recommends (`registry.fly.io`) unless there's a documented reason otherwise.
- Healthcheck endpoint at `/healthz` (web) returns 200 only when Postgres + Redis are both reachable. Spec from PRD §"Observability & Cost".

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-4-foundation-dual-process-dockerfile-fly-two-app-deployment-neon-postgres`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Foundation: dual-process Dockerfile + Fly two-app deployment + Neon Postgres (#4)" --body-file <path-to-pr-body>`. The PR body must include `Closes #4`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `docker build -t dropshelf:test .` — builds without errors locally.
2. `docker run --rm dropshelf:test pnpm start:web` boots the web entrypoint (will fail on missing env vars; that's expected — verify the failure is clear).
3. `docker run --rm dropshelf:test pnpm start:worker` boots the worker entrypoint.
4. `flyctl deploy --config fly.web.toml --app dropshelf-web` — deploys successfully.
5. `flyctl deploy --config fly.worker.toml --app dropshelf-worker` — deploys successfully.
6. `curl https://dropshelf-web.fly.dev/healthz` returns 200 with a body indicating Postgres + Redis are reachable.
7. `flyctl logs --app dropshelf-web` shows the web process running, migrations applied.
8. `flyctl logs --app dropshelf-worker` shows the worker process consuming queues (no jobs yet — just queue subscription).
9. Plant a transient DB connection failure (block the Neon endpoint or kill the connection); confirm `/healthz` returns non-200 and Fly's healthcheck reacts.
10. The GitHub Actions deploy workflow fires on a push to `main` and both apps redeploy.
11. Neon PITR is enabled (verify in the Neon console; screenshot or output in the PR).
12. `flyctl secrets list --app dropshelf-web` and `--app dropshelf-worker` show the full expected secret list.

Document every check in the PR description with the output.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did the image actually build locally?
- Did both Fly apps actually deploy and stay healthy for at least 5 minutes?
- Did the healthcheck return 200 from a real HTTP request?
- Did you verify Neon PITR is on by checking the Neon console?
- Did you confirm the GitHub Actions workflow fires by triggering it (or merging a PR to main)?
- Would you bet $100 that a fresh deploy from `main` will work tomorrow?

If you cannot verify something (e.g., you don't have Fly admin access to enable a feature), surface it as HITL in the PR. Do not claim "should work."

## Deliverables

- A PR titled `Foundation: dual-process Dockerfile + Fly two-app deployment + Neon Postgres (#4)` targeting `main` from the `issue-4-foundation-dual-process-dockerfile-fly-two-app-deployment-neon-postgres` branch.
- Files added/changed:
  - `Dockerfile` (multi-stage, single image).
  - `.dockerignore`.
  - `fly.web.toml`, `fly.worker.toml`.
  - `package.json` — `start:web`, `start:worker` scripts.
  - `app/routes/healthz.ts` (or RR7 equivalent) — the healthcheck endpoint.
  - `.github/workflows/deploy.yml` — deploy on push to main.
  - Documentation updates if there's a `README.md` or `docs/deployment.md` (don't create one if it doesn't already exist).
- PR body that includes:
  - Verification command output (items 1–12).
  - Full secret list with which app needs each.
  - Neon project ID, region, and PITR confirmation.
  - The pooled-vs-direct connection rationale.
  - Any HITL items the human must complete before merge.
- Issue #4's acceptance criteria checkboxes ticked.

## When you're stuck

- A Fly feature requires a billing tier you don't have access to → surface in PR as HITL.
- Migration-on-boot vs release-command — pick one and document. If migrations are slow, prefer the release command so web boot doesn't time out.
- The single-image-two-apps approach fights a Fly default → fix the config, do not split into two images. ADR 0006 wins.
- A secret can't be set because you don't have the production value yet → use a placeholder, document in the PR what the human must replace before merge.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 8–12 bullets:
   - The Dockerfile multi-stage plan.
   - The two Fly app configs and their differences.
   - The full secret list and source for each.
   - The healthcheck implementation strategy.
   - Migration timing (boot vs release command) with reasoning.
   - The GitHub Actions deploy workflow shape.
   - HITL items (what you'll need from the human, when).
3. Wait for confirmation **and** the necessary credentials.
4. Implement, verify each step, open the PR.
