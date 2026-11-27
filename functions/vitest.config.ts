import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 20_000,
    hookTimeout: 60_000,
    // Rules tests hit a real emulator and are slow/port-bound; keep them in
    // their own process so unit tests stay hermetic.
    pool: "forks",
    reporters: ["default"],
  },
});
