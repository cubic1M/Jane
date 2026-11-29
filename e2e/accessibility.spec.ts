import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { isHiddenPage } from "../src/config/hidden-pages";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { expectFinding } from "./report-page";
import { waitForImport } from "./import-wait";
import { signInWith } from "./session";
import { datedToToday } from "./fixture-dates";

// Every page, signed out and in, light and dark: no serious or critical WCAG 2.1 A/AA
// problems found by axe (step 33). Desktop only; the pages are the same on phones.

// About 60 pages, each scanned in light and dark: near 5 minutes on a busy runner.
test.setTimeout(600_000);

async function violations(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const results = await new AxeBuilder({ page })
    // The side chat is the chat page itself, checked on its own (/chat).
    .exclude('iframe[title="Chat with Jane"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${path} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

const SIGNED_OUT = [
  "/",
  "/login",
  "/signup",
  "/privacy",
  "/terms",
  "/security",
  "/offline",
  // The confirm page for a button in Jane's email (spec step 85).
];
const SIGNED_IN = [
  // The chat as the side panel shows it (it has no page of its own).
  "/chat?embed=1",
  "/home",
  "/plan",
  "/report",
  "/actions",
  "/insights",
  "/transactions",
  "/budgets",
  "/goals",
  "/net-worth",
  "/investments",
  "/investments/profile",
  "/investments/fees",
  "/investments/practice",
  "/investments/practice/settings",
  "/investments/review",
  "/investments/retirement",
  "/investments/rebalance",
  "/investments/auto",
  "/investments/accounts",
  "/investments/goals",
  "/investments/college",
  "/investments/hsa",
  "/investments/company-stock",
  "/investments/crypto",
  "/investments/cash",
  "/investments/retirement-accounts",
  "/investments/old-accounts",
  "/investments/retirement-income",
  "/investments/family",
  "/investments/property",
  "/investments/costly-products",
  "/investments/location",
  "/investments/plan-menu",
  "/investments/performance",
  "/investments/short-term",
  "/investments/sudden-money",
  "/investments/values",
  "/investments/family-file",
  "/loans",
  "/bills",
  "/settings",
  "/household",
  "/debt",
  "/year",
  "/subscriptions",
  "/check-in",
  // Spec steps 144 and 148.
  "/transfers",
  "/monthly",
  // The savings ledger and the monthly close.
  "/saved",
  "/close",
  // Spec steps 203 and 209.
  "/what-if",
  "/long-view",
  "/connect",
  "/import",
  "/things",
  "/afford",
  "/documents",
  "/insurance",
  "/insurance/claims",
  "/deadlines",
  "/life-events",
  "/tax-pack",
  "/taxes",
  "/taxes/profile",
  "/taxes/tags",
  "/taxes/self-employed",
  "/taxes/file",
  "/taxes/calendar",
  "/taxes/draft",
  "/taxes/health",
  "/settings/team-access",
  "/jane",
  "/money",
  "/ahead",
];
const ADMIN = [
  "/admin/queue",
  "/admin/metrics",
  "/admin/merchants",
  "/admin/options",
  "/admin/partners",
  "/admin/invites",
  "/admin/errors",
  "/admin/launch",
  "/admin/jobs",
  "/admin/replies",
  "/admin/health",
];

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("signed-out pages", async ({ page }) => {
      test.skip(test.info().project.name !== "chromium", "desktop only");
      const found: string[] = [];
      for (const path of SIGNED_OUT) found.push(...(await violations(page, path)));
      expect(found).toEqual([]);
    });

    test("signed-in and team pages", async ({ context, page, baseURL }) => {
      test.skip(test.info().project.name !== "chromium", "desktop only");
      test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
      const user = await signedInUser("admin");
      try {
        await signInWith(context, user.sessionToken, baseURL);
        await page.goto("/import");
        // Adding an account by hand is folded away: a first upload can make its own.
        const addAccount = page.locator("[data-add-account]");
        if ((await addAccount.getAttribute("open")) === null) {
          await addAccount.getByText("Add an account by hand").click();
        }
        await addAccount.getByLabel("Name").fill("Test Card");
        await addAccount.getByLabel("Type").selectOption({ label: "Credit card" });
        await addAccount.getByRole("button", { name: "Add account" }).click();
        // The upload goes into it once it shows as chosen.
        await expect(page.locator('select[name="accountId"] option:checked')).toHaveText(
          /^Test Card /,
        );
        await page
          .locator('input[type="file"]')
          .setInputFiles(datedToToday(["e2e/fixtures/sample-card.csv"]));
        await page.getByRole("button", { name: "Preview" }).click();
        await page.getByRole("button", { name: /Import \d+ transactions/ }).click();
        await waitForImport(page);
        // It may be folded behind "more" (the report opens with the three that matter most).
        await expectFinding(page, /Netflix went up/);
        const card = await page
          .getByRole("link", { name: /Netflix went up/ })
          .first()
          .getAttribute("href");

        const found: string[] = [];
        // Pages the read-only beta hides (src/config/hidden-pages.ts) redirect: not scanned.
        for (const path of [...SIGNED_IN, card ?? "/report", ...ADMIN].filter(
          (p) => !isHiddenPage(p),
        )) {
          found.push(...(await violations(page, path)));
        }
        expect(found).toEqual([]);
      } finally {
        await deleteUser(user.userId);
      }
    });
  });
}
