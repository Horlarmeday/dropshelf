// Application logger.
//
// A single pino instance for all server-side logging. JSON in production (so it
// ships cleanly to log aggregators); pretty-printed in development for
// readability. Use child loggers (`logger.child({ ... })`) to attach
// per-request / per-shop context so every line in a flow carries the same
// identifying fields.
//
// Level is controlled by LOG_LEVEL (defaults: debug in dev, info in prod).

import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";
const isTest = process.env.NODE_ENV === "test" || process.env.VITEST === "true";

const level =
  process.env.LOG_LEVEL ?? (isProduction ? "info" : isTest ? "silent" : "debug");

// Pretty transport only in dev — never in prod (slower, non-JSON) and never in
// tests or when silenced (a transport spins up a worker thread we don't need).
const usePretty = !isProduction && !isTest && level !== "silent";

export const logger = pino({
  level,
  ...(usePretty
    ? {
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "SYS:HH:MM:ss" },
        },
      }
    : {}),
});

export type Logger = typeof logger;
