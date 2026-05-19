// DropShelf BullMQ worker entry point.
//
// Per ADR 0006, the production deploy runs two Fly apps from a single Docker
// image — `dropshelf-web` (the React Router 7 server) and `dropshelf-worker`
// (this process). They share env, Postgres (Neon), Redis (Fly), and R2.
//
// This file is a placeholder for the layout. The actual BullMQ scaffolding,
// per-stage queues, and stage consumers (`bg-removal`, `classify`,
// `bind-shopify`, `ops`) land in issue #7. Until then, this entry point exits
// non-zero so anyone who accidentally boots it gets a clear pointer.

console.error(
  "[dropshelf-worker] not implemented yet — BullMQ scaffolding lands in issue #7.",
);
process.exit(1);
