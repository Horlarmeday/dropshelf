You are implementing GitHub issue #7 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it.
2. The issue: run `gh issue view 7 -R Horlarmeday/dropshelf`. Read the full body including the `## TDD plan` section at the bottom.
3. `docs/prd-mvp.md` — at minimum the "Pipeline & AI → Pipeline Workers" section, the "Rate Limiting" section, and the "Performance SLO" section.
4. `docs/adr/0008-*.md` (per-stage BullMQ queues) — this is the foundational decision driving the queue layout.
5. `docs/adr/0006-*.md` (two Fly apps from one Docker image) — confirms that the worker process is a separate entrypoint from the web app.
6. Confirm issues #2 and #6 are merged. This issue depends on the dev loop, the test harness, and the schema being in place.

## Band

Issue #7 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md`:
- Write the integration tests for the queue infrastructure **before** wiring it up.
- Real Redis (via docker compose — should already exist from #2's test harness).
- Real BullMQ — no mocks.
- The TDD plan in the issue body lists the exact cases. Cover all of them.

## Scope of this issue (don't exceed it)

What's in scope:
- Add BullMQ as a dependency.
- Create `worker/` directory at the repo root (sibling to `app/`) per PRD §"Code organization".
- Define the four per-stage queues per ADR 0008:
  - `bg-removal`
  - `classify`
  - `bind-shopify`
  - `ops` (non-pipeline jobs: emails, daily overage, monthly reset, etc.)
- Create a queue factory `worker/queues/index.ts` that exports typed queue instances and a typed `enqueue<JobName>` helper for each.
- Create a worker entrypoint `worker/index.ts` that:
  - Boots all four queue consumers with no-op processors for now.
  - Logs structured JSON (Axiom-ready format) per job lifecycle event.
  - Handles graceful shutdown (SIGTERM/SIGINT): drains in-flight jobs up to a configurable timeout, then exits cleanly.
  - Exposes a `/healthz` endpoint or equivalent stdout signal that #32's healthcheck can hook into later.
- Per-queue concurrency caps are **configurable via env** (`BG_REMOVAL_CONCURRENCY`, `CLASSIFY_CONCURRENCY`, `BIND_SHOPIFY_CONCURRENCY`, `OPS_CONCURRENCY`) with sane defaults matching PRD §"Performance SLO" (10 / 5 / 2 / 5).
- Default retry policy: 3 attempts with exponential backoff. Configurable per-queue.
- Failed jobs (exhausted retries) land in BullMQ's failed state — do NOT delete them. Later issues will surface them in the Review Queue or alert ops.
- A `worker/lib/jobLogger.ts` that wraps a job execution with structured logging (job ID, queue, attempt count, duration, result/error).
- Integration tests in `worker/__tests__/queues.test.ts` covering everything the issue's TDD plan lists:
  - Each queue exists and accepts jobs.
  - A no-op job round-trips on each queue.
  - Per-queue concurrency caps are honored (enqueue more than the cap, observe no more than N run simultaneously).
  - Retry policy: a job that throws on attempts 1–2 succeeds on attempt 3.
  - Permanent failure: a job that always throws lands in the failed state after exhausting retries.
  - Graceful shutdown: in-flight job completes before the worker exits.
  - Structured log output matches the expected JSON shape.

What's NOT in scope:
- The actual BG-removal logic — that's #15.
- The actual classify logic — that's #15.
- The actual Shopify bind logic — that's #14.
- The full pipeline tracer with mock AI — that's #13.
- Real provider adapters — that's #15.
- The SSE event bus — that's #16. But: this issue should leave a clear seam where worker job completion events will eventually publish to the bus. A `worker/lib/events.ts` stub with an `emit(event)` no-op is fine.
- The ops queue's actual jobs (daily overage, monthly reset, etc.) — that's #27. Just stand up the queue and prove it works.
- Dockerfile and Fly deployment — that's #4.

If you find yourself implementing pipeline logic, stop. This issue is the queue scaffolding only.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout.
- BullMQ on Redis. No alternative queue systems.
- One BullMQ queue per pipeline stage (ADR 0008). Do NOT create one mega-queue with job types.
- The worker is a separate Node entrypoint from the web app. Same TypeScript codebase, same `tsconfig`, same `node_modules`, different start command.
- Shared domain logic lives in `app/lib/`. The worker imports from `app/lib/` freely; the web app does NOT import from `worker/`.
- Structured logs only. No raw `console.log`. If `app/lib/test/factories.ts` from #6 needs to log, use the same structured logger.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration` — the queue tests pass against real Redis from docker compose.
2. Start Redis + the worker locally: `docker compose -f docker-compose.test.yml up -d redis && pnpm worker:dev` (or however the start command is wired). Worker boots and logs "ready" with all four queues registered.
3. Enqueue a test job from a script or REPL: `node -e "import { bgRemovalQueue } from './worker/queues/index.js'; await bgRemovalQueue.add('test', {})"` (or equivalent). Observe the worker pick it up and log the lifecycle.
4. Kill the worker with SIGTERM mid-job. Observe graceful shutdown logs. Restart the worker. Observe the job was either completed or returned to the queue (depending on whether it finished before shutdown).
5. Enqueue 20 jobs on `bg-removal` with concurrency capped at 10. Observe no more than 10 run simultaneously (check via `bullmq` introspection or log timing).
6. Plant a job that throws. Observe 3 retry attempts, then it lands in failed state — not deleted.
7. `pnpm test:unit` still passes (you should not have added unit tests for queue infra — it's integration territory — but make sure you didn't break #2's harness).
8. Lint passes; no `console.log` survives.

Document every one of these checks in the PR description with the output.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did you run every command above?
- Did you observe each queue accepting and processing a real job?
- Did you watch graceful shutdown work end-to-end?
- Did you verify the failed-state behavior with a planted failure?
- Would you bet $100 that #13 (the pipeline tracer) can be implemented against this queue layer without changes?

No "should work" claims. If something can't be verified locally (e.g., behavior under real production Redis load), say so explicitly.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-7-foundation-bullmq-redis-per-stage-queue-scaffolding`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Foundation: BullMQ + Redis + per-stage queue scaffolding (#7)" --body-file <path-to-pr-body>`. The PR body must include `Closes #7`.
- Do not merge the PR yourself — the human reviews and merges.

## Deliverables

- A PR titled `Foundation: BullMQ + Redis + per-stage queue scaffolding (#7)` targeting `main` from the `issue-7-foundation-bullmq-redis-per-stage-queue-scaffolding` branch.
- Files added/changed:
  - `worker/index.ts` — worker entrypoint.
  - `worker/queues/index.ts` — queue factory + typed enqueue helpers.
  - `worker/queues/bg-removal.ts`, `worker/queues/classify.ts`, `worker/queues/bind-shopify.ts`, `worker/queues/ops.ts` — per-queue config (concurrency, retry, etc.).
  - `worker/lib/jobLogger.ts` — structured logging wrapper.
  - `worker/lib/events.ts` — event bus stub (for #16 later).
  - `worker/__tests__/queues.test.ts` — integration tests covering the TDD plan.
  - `package.json` — `worker:dev`, `worker:start` scripts; BullMQ dependency; env defaults if applicable.
  - `docker-compose.test.yml` — ensure Redis is exposed (should already exist from #2).
- PR body that includes:
  - The verification command output (items 1–8).
  - The four env vars for concurrency tuning with their defaults and reasoning (cross-reference PRD §"Performance SLO").
  - The retry policy values per queue with reasoning.
  - The structured log schema (one example log line per lifecycle event).
- Issue #7's acceptance criteria checkboxes ticked.

## When you're stuck

- BullMQ version choice ambiguous → use the latest stable. Document the version in the PR.
- Redis connection config differs between dev and test → use a single connection-builder helper that reads env. Document.
- Graceful shutdown timing is platform-dependent → test the default; if it's too tight, expose it as an env var.
- A test is flaky due to BullMQ internal timing → do not add `sleep` calls. Use BullMQ's event APIs (`queueEvents.on('completed', ...)`) to wait deterministically.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 8–12 bullets:
   - Your queue layout (the four queues, their concurrency defaults, their retry policies).
   - Your worker entrypoint structure.
   - Your test plan — which integration tests you'll write, in what order, and what each one proves.
   - Any decisions you've already had to make (BullMQ version, Redis connection strategy, log schema).
3. Wait for confirmation.
4. Implement integration tests first (the band requires it), then the scaffolding to make them pass.
5. Verify, open the PR.
