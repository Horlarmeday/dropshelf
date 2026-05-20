# DropShelf — single image, two Fly apps (ADR 0006).
# Multi-stage build: deps → build → runtime.
# The same image is deployed to `dropshelf-web` and `dropshelf-worker`;
# the start command is chosen by each Fly app's config, not this Dockerfile.

ARG NODE_VERSION=20.19-alpine

# ---------- Stage 1: deps ----------
# Install all dependencies (incl. dev) for the build stage.
FROM node:${NODE_VERSION} AS deps
RUN apk add --no-cache openssl libc6-compat
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.17.1 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma

RUN pnpm install --frozen-lockfile

# ---------- Stage 2: build ----------
FROM node:${NODE_VERSION} AS build
RUN apk add --no-cache openssl libc6-compat
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.17.1 --activate

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NODE_ENV=production \
    CI=true
RUN pnpm prisma generate \
 && pnpm build

# Prune to production-only dependencies for the runtime stage.
# `CI=true` (set above) is required so pnpm prune does not refuse to
# remove `node_modules` without a TTY.
RUN pnpm prune --prod

# ---------- Stage 3: runtime ----------
FROM node:${NODE_VERSION} AS runtime
RUN apk add --no-cache openssl libc6-compat tini
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080

RUN corepack enable && corepack prepare pnpm@10.17.1 --activate

# Copy production artifacts. The `node` user (uid 1000) ships with node:alpine.
COPY --from=build --chown=node:node /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/worker ./worker
COPY --from=build --chown=node:node /app/public ./public

USER node

EXPOSE 8080

ENTRYPOINT ["/sbin/tini", "--"]
# Default to the web entrypoint; Fly's worker app overrides via `cmd` in fly.worker.toml.
CMD ["pnpm", "run", "start:web"]
