// Worker logger.
//
// A single pino instance for all worker-side logging. JSON in production (so
// Axiom and Fly's log shipper ingest line-delimited JSON cleanly); pretty-
// printed in development for readability. Mirrors app/lib/logger.ts on the web
// side so both halves of the project produce identically-shaped logs.
//
// `base.service` is set here so every line auto-carries `service:
// "dropshelf-worker"` — no caller has to remember to attach it.
//
// Level is controlled by LOG_LEVEL (defaults: info in prod, debug in dev,
// silent in tests). Per ADR 0006, web and worker share env vars on Fly, so a
// single LOG_LEVEL knob flips both sides together; we deliberately do NOT
// introduce a WORKER_LOG_LEVEL escape hatch.

import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";
const isTest = process.env.NODE_ENV === "test" || process.env.VITEST === "true";

const level =
  process.env.LOG_LEVEL ?? (isProduction ? "info" : isTest ? "silent" : "debug");

// Pretty transport only in dev — never in prod (slower, non-JSON) and never in
// tests or when silenced (a transport spins up a worker thread we don't need).
// No test imports this module today, but the silencing matches app/lib/logger.ts
// so the day a worker integration test does pull it in, it stays quiet.
const usePretty = !isProduction && !isTest && level !== "silent";

export const logger = pino({
  level,
  base: { service: "dropshelf-worker" },
  ...(usePretty
    ? {
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "yyyy-mm-dd HH:MM:ss" },
        },
      }
    : {}),
});

export type Logger = typeof logger;

/**
 * Canonical error-field shape for worker logs. Produces `{ error: { name,
 * message, stack } }` so every error line carries a stack trace (the main
 * dev-readability win) while keeping the existing `error.name`/`error.message`
 * schema that Axiom queries already use (the schema is strictly additive — new
 * optional `error.stack`, no field renames).
 */
export function errFields(err: Error): { error: { name: string; message: string; stack?: string } } {
  return { error: { name: err.name, message: err.message, stack: err.stack } };
}
