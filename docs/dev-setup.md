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

The worker process (`worker/index.ts`) is **not** started by `pnpm dev`. It's a
placeholder until issue #7 introduces BullMQ; running it directly will exit
non-zero with an explanatory error.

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

## What's deferred to later issues

This page covers the issue #2 baseline only. The following are explicitly
deferred (don't add them here):

- Full Prisma schema and seed script — **#6**.
- BullMQ queues, Redis-backed worker scaffolding — **#7**.
- Dockerfile + Fly deployment — **#4**.
- Polaris Web Components shell and IA — **#3**.

Each of those issues updates this doc as it lands.
