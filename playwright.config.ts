import { execFileSync } from "node:child_process";
import { defineConfig, devices } from "@playwright/test";
import { E2E_AUTH_SECRET } from "./e2e/db";
import { SUITE_RUNS_WITHOUT_BYPASS } from "./src/config/deny-by-default";

// E2E_PORT lets several checkouts run the end-to-end tests at once.
const PORT = Number(process.env.E2E_PORT ?? 3000);

// Signed-in tests need a scratch database (see e2e/db.ts); the dev server gets it too.
const scratchDatabase = process.env.E2E_DATABASE_URL;

// The server logs in as production's login does, with no table of its own (docs/security/rls.md).
// The tests' own rows go through the owner (e2e/db.ts). This file loads again in every worker.
function appLogin(ownerUrl: string): string {
  const on = process.env.TEST_NO_BYPASS
    ? process.env.TEST_NO_BYPASS === "1"
    : SUITE_RUNS_WITHOUT_BYPASS;
  if (!on) return ownerUrl;
  if (process.env.TEST_WORKER_INDEX === undefined) {
    execFileSync("node", ["scripts/ensure-app-login.mjs", ownerUrl], { stdio: "inherit" });
  }
  const url = new URL(ownerUrl);
  url.username = "jane_app";
  url.password = "jane_app_local_only";
  return url.toString();
}

// E2E_PROD=1 (CI) tests a production build with `next start` instead of `next dev`: no page
// waits on its first compile, so the run is shorter and the timings are what people get. The
// build is made beforehand, in CI once for both shards; locally dev stays. To run it here:
// TRY_JANE=1 DEMO_BANK=1 DEMO_ADVICE=1 SIMULATED_AGENT=1 npx next build, then E2E_PROD=1.
const prod = process.env.E2E_PROD === "1";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // The JSON says which tests a retry saved: scripts/flake-list.mjs reads it.
  reporter: process.env.CI
    ? [["list"], ["json", { outputFile: process.env.E2E_RESULTS_FILE ?? "ci-results/e2e.json" }]]
    : "list",
  // The dev server compiles each page on its first visit, which can take several seconds.
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
    // Each worker looks like its own visitor. Sharing one IP, a run's workers reach the per-IP limits
    // (src/config/rate-limits.ts), and a 429 can look like any test's failure. Tests of those limits
    // set their own.
    extraHTTPHeaders: {
      "x-forwarded-for": `10.77.0.${Number(process.env.TEST_WORKER_INDEX ?? 0) % 250}`,
    },
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: prod ? `npm run start -- -p ${PORT}` : `npm run dev -- -p ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    // A running server may be pointed at another database, so never reuse one for
    // signed-in tests.
    reuseExistingServer: !process.env.CI && !scratchDatabase,
    timeout: 120_000,
    env: scratchDatabase
      ? {
          DATABASE_URL: appLogin(scratchDatabase),
          DIRECT_URL: scratchDatabase,
          AUTH_SECRET: E2E_AUTH_SECRET,
          // A fixed test-only key for encrypting secrets (admin two-factor, Plaid tokens).
          TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
          ANTHROPIC_API_KEY: "",
          // The bill check (src/lib/bills) is on for its own specs; no Claude key, so a bill is never read.
          BUSINESS: "1",
          // Jane's chat answers a few scripted messages with a fake Claude (no key, no cost):
          // src/lib/jane-agent/fake-chat-claude.ts.
          CHAT_FAKE_CLAUDE: "1",
          // The paper account's prices: the sample market, never a price service, in tests.
          PAPER_SAMPLE_PRICES: "1",
          // The events box reads seeded events; a page view never asks GDELT or the feeds.
          EVENTS_REFRESH: "off",
          RESEND_API_KEY: "",
          // What a production build turns off unless asked: the demo bank, the ways of trying
          // Jane, demo advice and the simulated calls and company mail the tests drive; and the
          // site's own address here is plain HTTP, so cookies keep their plain names.
          ...(prod
            ? {
                DEMO_BANK: "1",
                TRY_JANE: "1",
                TRY_STATEMENT: "1",
                DEMO_ADVICE: "1",
                SIMULATED_AGENT: "1",
                AUTH_URL: `http://localhost:${PORT}`,
                AUTH_TRUST_HOST: "true",
              }
            : {}),
        }
      : {},
  },
});
