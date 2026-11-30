import { expect, test } from "@playwright/test";
import { E2E_DATABASE_URL, deleteUser } from "./db";
import { demoPerson } from "./demo-person";

// The Taxes page's calculation ladder (Tax T24): every line opens in place to what is inside it, a
// line can be said to be wrong right there, the estimate moves at once with the before and after
// shown, and the undo puts it back.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(240_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

test("open a line, leave a payer out, see before and after, and undo it", async ({
  context,
  page,
  baseURL,
}) => {
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/taxes#estimate");
  const estimate = page.getByRole("region", { name: "Your 2026 estimate" });
  const ladder = estimate.getByRole("region", { name: "How it adds up" });
  await expect(ladder).toBeVisible();

  // The lines read top to bottom, each opening in place.
  for (const label of ["What came in", "Adjusted income", "What is taxed", "Total federal tax"])
    await expect(ladder.locator("summary").filter({ hasText: label })).toBeVisible();
  const came = ladder.locator('[data-ladder-row="income"]');
  await came.getByText("What came in").click();
  await expect(came.getByText("Pay from a job")).toBeVisible();

  // No sideways scroll, on the computer or the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // A deposit is not income: the estimate moves and says how.
  await came.getByText(/The deposits Jane counted/).click();
  const leave = came.getByRole("button", { name: /^Not income/ }).first();
  await leave.click();
  const feedback = estimate.getByTestId("before-after");
  await expect(feedback).toContainText(/^Before: about .* Now: about /);
  const first = (await feedback.textContent()) ?? "";

  // The line now says what was pointed out, with its undo; undoing moves it back.
  const pointed = came.getByRole("list", { name: "What you pointed out here" });
  await expect(pointed).toContainText("not income");
  await pointed.getByRole("button", { name: /^Undo/ }).click();
  await expect(feedback).not.toHaveText(first);
  await expect(pointed).toHaveCount(0);
});

test("a tax payment is added from the already-paid line", async ({ context, page, baseURL }) => {
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/taxes#estimate");
  const ladder = page
    .getByRole("region", { name: "Your 2026 estimate" })
    .getByRole("region", { name: "How it adds up" });
  const paid = ladder.locator('[data-ladder-row="paid"]');
  await paid.getByText("Already paid").click();
  const form = paid.locator("details").filter({ hasText: "This is a tax payment" });
  await form.getByText("This is wrong").click();
  await form.getByLabel("I paid the IRS").check();
  await form.getByLabel("Amount in dollars").fill("500");
  await form.getByRole("button", { name: "Work it out again" }).click();
  await expect(page.getByTestId("before-after")).toContainText(/Before: about .* Now: about /, {
    timeout: 45_000,
  });
});

test("the credits section is on the estimate, and how you file is answered from the assumption", async ({
  context,
  page,
  baseURL,
}) => {
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/taxes#estimate");
  const estimate = page.getByRole("region", { name: "Your 2026 estimate" });
  const credits = estimate.getByRole("region", { name: "Credits and deductions Jane checked" });
  await expect(credits).toBeVisible();
  // With no rule for the year it says so; with rules, each state is a group.
  await expect(
    credits
      .getByText(/no credit rules for 2026|In your estimate|May fit|Can't tell yet|Doesn't fit/)
      .first(),
  ).toBeVisible();

  // Jane assumed how this person files: one tap answers it there.
  await expect(estimate.getByText("How do you file?")).toBeVisible();
  await estimate.getByRole("button", { name: "Head of household" }).click();
  await expect(estimate.getByText("How do you file?")).toHaveCount(0);
  await expect(estimate.getByText(/haven't told me how you file/)).toHaveCount(0);
});
