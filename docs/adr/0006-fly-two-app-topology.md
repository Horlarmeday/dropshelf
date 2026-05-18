# ADR 0006: Fly.io Two-App Topology (Web + Worker from Single Image)

**Status:** Accepted
**Date:** 2026-05-17

## Context

DropShelf has two workloads with different load profiles:
- **Web**: HTTP requests from merchants in Shopify Admin. Steady, low-CPU, bursty during business hours.
- **Worker**: Pipeline jobs (BG removal, VLM, alt-text, CDN upload). Bursty during drops, can saturate CPU/IO for minutes.

Running both in a single Node process means pipeline bursts stall HTTP handlers. Running both as sibling processes in one container couples scaling. Running on serverless (Vercel, Cloudflare Workers) fights the pipeline's natural shape (minutes-long jobs hitting request timeouts).

## Decision

Two Fly.io apps built from a **single Docker image**, differentiated by start command:
- `dropshelf-web` — runs the React Router 7 server.
- `dropshelf-worker` — runs the BullMQ consumer.

They share: image, env vars, Postgres (Neon), Redis (Fly), and R2 bucket. They scale independently based on their own metrics (web on HTTP load, worker on queue depth).

Supporting services:
- **Postgres**: Neon (separate from compute, scale-to-zero).
- **Redis**: Fly's managed Redis or upstash, for BullMQ.
- **Object storage**: Cloudflare R2.
- **Progress channel**: SSE from worker → web → browser.

## Consequences

**Positive**
- Independent scaling: pipeline spikes don't oversize web; web traffic doesn't undersize workers.
- Crash isolation: a worker OOM doesn't take down the embedded app.
- Single deploy artifact: same image, same CI, two start commands.
- Standard pattern; well-documented Shopify-app deployment story.

**Negative**
- Two Fly apps to monitor and deploy (mitigated by shared CI).
- Cross-process communication via Redis/Postgres rather than in-memory.
- Slightly higher baseline cost vs. single small container (still <$30/month at MVP volume).

## Alternatives considered

- **Single Fly app, in-process queue**: simplest; pipeline starves HTTP.
- **Single Fly app, supervisord with sibling processes**: couples scaling for no benefit.
- **Cloudflare Workers + Queues + Durable Objects**: forces queue-based orchestration on every flow; high learning curve.
- **Vercel + Inngest/Trigger.dev**: two vendors, coordination seam.
- **AWS ECS Fargate**: maximum flexibility, maximum config burden, no reason to be on AWS yet.
