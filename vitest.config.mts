import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    // The access proof writes for everyone in the database it is given, so it runs alone, by
    // npm run test:access and a CI job of its own (docs/security/access-proof.md).
    exclude: [
      ...configDefaults.exclude,
      ...(process.env.ACCESS_PROOF === "1" ? [] : ["**/*.proof.test.ts"]),
    ],
    restoreMocks: true,
    // Spec step 293: no test calls Anthropic; a request to its API fails the test. Spec step 302:
    // no test calls Alpaca either.
    setupFiles: [
      "src/test-setup/no-anthropic.ts",
      "src/test-setup/no-alpaca.ts",
      "src/test-setup/sync-snapshots.ts",
      "src/test-setup/no-bypass.ts",
      "src/test-setup/payee-mask-stub.ts",
    ],
    globalSetup: ["src/test-setup/sync-snapshots-dir.ts", "src/test-setup/no-bypass-global.ts"],
    // The integration tests run against a real database on shared CI runners; with dozens of
    // pull requests running at once, tests that finish in 3-4 seconds locally have passed 20
    // seconds (flows, loan applications, tax profile); 60s was still hit under load. A test that hangs still fails, just later.
    testTimeout: 120_000,
    // Setup hooks that link and sync a demo bank (about 100 integration files) hit the default
    // 10s on a busy runner and fail at random, holding up unrelated pull requests.
    hookTimeout: 60_000,
  },
});
