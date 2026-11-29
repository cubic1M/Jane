import { expect, test } from "@playwright/test";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { waitForImport } from "./import-wait";
import { signInWith } from "./session";
import { datedToToday } from "./fixture-dates";

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(120_000);
test.use({ viewport: { width: 375, height: 812 } });

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

test("a person fixes a category for a merchant @critical", async ({ context, page, baseURL }) => {
  const user = await signedInUser("admin");
  userId = user.userId;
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
  await expect(page.locator('select[name="accountId"] option:checked')).toHaveText(/^Test Card /);
  await page
    .locator('input[type="file"]')
    .setInputFiles(datedToToday(["e2e/fixtures/sample-card.csv"]));
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByRole("button", { name: /Import \d+ transactions/ }).click();
  await waitForImport(page);

  await page.goto("/transactions?q=netflix");
  await page.locator("summary").first().click();
  await page.getByLabel("Category").first().selectOption({ label: "Other entertainment" });
  await page.getByLabel("Always use this for this merchant").first().check();
  await page.getByRole("button", { name: "Save category" }).first().click();
  await expect(
    page.getByRole("status").filter({ hasText: "Saved for this merchant" }),
  ).toBeVisible();

  await page.reload();
  await expect(page.getByText("(yours)").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your merchant rules" })).toBeVisible();
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBeLessThanOrEqual(0);
  // Font metrics differ by platform (Linux draws text boxes wider than macOS), so check a
  // narrower phone too: a row that only just fits at 375px shows up here everywhere.
  await page.setViewportSize({ width: 320, height: 812 });
  expect(await overflow()).toBeLessThanOrEqual(0);
});
