import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Unit-test config.
//
// Runs pure modules — no DB, no Redis, no AI providers. Per PRD §"What makes a
// good DropShelf test", these tests run in milliseconds and don't need
// docker-compose. Integration tests live in *.integration.test.ts files and
// are excluded here; they're picked up by vitest.integration.config.ts.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    include: ["app/**/*.test.ts", "worker/**/*.test.ts"],
    exclude: [
      "**/node_modules/**",
      "**/build/**",
      "**/*.integration.test.ts",
    ],
    globals: false,
    passWithNoTests: true,
  },
});
