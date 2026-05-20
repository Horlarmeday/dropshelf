# Local dev setup

This is the developer onboarding doc for DropShelf. It assumes a Mac or Linux
machine with Docker, Node ≥20.19 (matches `package.json` engines), and pnpm.

## 1. Prereqs

- **Node.js** ≥20.19 (or ≥22.12). Use `nvm` or `fnm`.
- **pnpm** ≥9. `npm install -g pnpm` or `corepack enable`.
- **Docker** with Compose v2. Used for the integration test substrate.
- **Postgres**, one of:
  - Local Docker (a `postgres:16-alpine` you run yourself), or
  - Homebrew (`brew install postgresql@16 && brew services start postgresql@16`), or
  - A Neon dev branch (free tier — see [neon.tech](https://neon.tech)).
- **Shopify CLI** ≥3.85. `npm install -g @shopify/cli`.
- **A Shopify Partners account** and at least one development store
  ([create one](https://shopify.dev/docs/apps/tools/development-stores)).

## 2. Clone and install

```bash
git clone <repo-url> dropshelf
cd dropshelf
pnpm install
```

## 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env`:

- `DATABASE_URL` — point at your local Postgres. The default
  `postgresql://postgres:postgres@localhost:5432/dropshelf?schema=public` works
  if you ran `createdb dropshelf` or are using the Docker image with those
  credentials.
- `SHOPIFY_API_KEY` / `SHOPIFY_API_SECRET` — left blank. `shopify app dev` fills
  these in on first run via `shopify.app.toml`.
- `AI_PROVIDER=mock` — leave as `mock`. Live providers (BG removal, VLM,
  safety) land in issues #14 and #15.

## 4. Apply the Prisma schema

```bash
pnpm prisma generate          # generates the @prisma/client types
pnpm prisma migrate dev       # creates the dev DB and applies migrations
```

For issue #2 only the `Session` table is defined (used by the Shopify session
storage adapter). Issue #6 introduces the rest of the schema.

## 5. Run the embedded app

```bash
pnpm dev
```

This launches `shopify app dev`, which:

- Spawns a Cloudflare tunnel and registers the tunneled URL with Shopify.
- Boots the React Router 7 server on the tunneled URL.
- Prints a "Press P to preview" prompt — pressing `P` opens your dev store with
  the app installed inside Shopify Admin.

The worker process (`worker/index.ts`) is **not** started by `pnpm dev`. It's
a placeholder heartbeat loop until issue #7 introduces BullMQ. Run it locally
with `pnpm start:worker` if you want to see the heartbeat log line.

## 6. Run the tests

### Unit tests

Pure modules, no DB or Redis. Sub-second.

```bash
pnpm test:unit
```

### Integration tests

Real Postgres + real Redis (mocked AI per `AI_PROVIDER=mock`). Requires the
test substrate to be up:

```bash
pnpm test:up           # boots docker-compose.test.yml (Postgres :5433, Redis :6380)
pnpm test:integration
pnpm test:down         # tears it down when you're done
```

Defaults the harness uses (override via env if needed):

- `TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public`
- `TEST_REDIS_URL=redis://localhost:6380`

The first integration run applies the Prisma schema to the test DB via
`prisma db push`. Subsequent runs skip the push if the schema is already
current.

## 7. Lint, typecheck, build

```bash
pnpm lint              # ESLint — no-console is an error (PRD non-negotiable)
pnpm typecheck         # react-router typegen + tsc --noEmit
pnpm build             # production bundle
```

## 8. Production deployment (Fly.io two-app topology)

DropShelf production runs as two Fly.io apps from a **single Docker image**
(ADR 0006): `dropshelf-web` (the RR7 server) and `dropshelf-worker` (BullMQ
consumer; placeholder heartbeat until #7). The image is defined by the
multi-stage `Dockerfile` at the repo root; each Fly app picks its start
command from `fly.web.toml` / `fly.worker.toml`.

### One-time setup (HITL)

1. `flyctl auth login`
2. `flyctl apps create dropshelf-web --org <org>`
3. `flyctl apps create dropshelf-worker --org <org>`
4. Provision a Neon Pro project, enable **7-day PITR** in the Neon console,
   and grab two connection strings:
   - **Pooled** (PgBouncer, `?pgbouncer=true&connect_timeout=15`) for web.
   - **Direct** for the worker (long-lived BullMQ + Prisma transactions
     break under PgBouncer transaction-mode pooling).
5. Provision Redis (Upstash recommended; Fly Redis is also Upstash-backed).
   Real BullMQ usage lands in #7 — set a placeholder URL until then.
6. Create the GitHub Actions secret `FLY_API_TOKEN`
   (`flyctl tokens create deploy -x 8760h`).

### Set secrets

The web and worker apps share most secrets but differ on `DATABASE_URL`:

```bash
# Web — pooled DSN
flyctl secrets set --app dropshelf-web \
  DATABASE_URL="postgres://...neon.tech/...-pooler?...&pgbouncer=true" \
  SHOPIFY_API_KEY="..." \
  SHOPIFY_API_SECRET="..." \
  SHOPIFY_APP_URL="https://app.dropshelf.app" \
  SCOPES="write_products,write_files" \
  REDIS_URL="rediss://..."

# Worker — direct DSN
flyctl secrets set --app dropshelf-worker \
  DATABASE_URL="postgres://...neon.tech/...?sslmode=require" \
  SHOPIFY_API_KEY="..." \
  SHOPIFY_API_SECRET="..." \
  SHOPIFY_APP_URL="https://app.dropshelf.app" \
  SCOPES="write_products,write_files" \
  REDIS_URL="rediss://..."
```

### Deploy

Pushing to `main` triggers `.github/workflows/deploy.yml`, which deploys
web first (running `pnpm migrate:deploy` as the Fly `release_command`) and
then the worker. Manual deploys:

```bash
flyctl deploy --config fly.web.toml --app dropshelf-web --remote-only
flyctl deploy --config fly.worker.toml --app dropshelf-worker --remote-only
```

### Healthcheck

`GET /healthz` on the web app returns:

- **200** with `{ ok: true, postgres: "ok", redis: "skipped", ... }` when
  Postgres responds to `SELECT 1`.
- **503** with `{ ok: false, postgres: "fail", error: "..." }` otherwise.

Redis is reported as `skipped` until issue #7 wires the BullMQ client.

## What's deferred to later issues

The following remain explicitly deferred:

- Full Prisma schema and seed script — **#6**.
- BullMQ queues, Redis-backed worker scaffolding, healthcheck Redis probe
  — **#7**.
- Sentry / Axiom observability — **#32**.
- Polaris Web Components shell and IA — **#3** (delivered).
- Dockerfile + Fly deployment — **#4** (delivered).

Each of those issues updates this doc as it lands.
