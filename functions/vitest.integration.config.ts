import { defineConfig } from "vitest/config";

/**
 * Integration tests drive the real callables against the Firestore emulator.
 * They share emulator state, so they run in a single fork, sequentially.
 */
export default defineConfig({
  test: {
    include: ["test/integration/**/*.test.ts"],
    environment: "node",
    env: {
      AURELITH_ENV: "test",
      AURELITH_INVITE_SIGNING_SECRET: "x".repeat(40),
    },
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    reporters: ["default"],
  },
});
