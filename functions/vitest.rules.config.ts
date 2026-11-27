import { defineConfig } from "vitest/config";

/**
 * Rules tests share ONE emulator instance whose state is cleared between tests,
 * so the two files must never interleave: running them in parallel made the
 * storage suite observe a Firestore that the Firestore suite had just cleared.
 */
export default defineConfig({
  test: {
    include: ["test/rules/**/*.test.ts"],
    environment: "node",
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    reporters: ["default"],
  },
});
