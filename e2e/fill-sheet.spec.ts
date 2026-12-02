import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { E2E_DATABASE_URL, deleteUser } from "./db";
import { demoPerson } from "./demo-person";

// The fill sheet (prefill system, design PR 6), as a sample person on a phone and a desktop: from a
// card's page, "I'll do it myself" opens the sheet; a missing question is answered; a value is
// changed; the message is copied; nothing is saved (sample data), nothing is sent, there is no mail
// link; and "I did it" marks it done. On the page of its own, a finding with no Yes goes back to its
// card. Nothing sideways, targets at least 44px.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(180_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
  userId = undefined;
});

async function findingOf(user: string, type: string): Promise<string> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM findings WHERE user_id = $1 AND type::text = $2 ORDER BY created_at LIMIT 1",
      [user, type],
    );
    if (!rows[0]) throw new Error(`the demo person has no ${type} finding`);
    return rows[0].id;
  } finally {
    await client.end();
  }
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

// A click before the page has hydrated can be lost: click until it takes.
async function takeDiy(page: Page) {
  await expect(async () => {
    const mine = page.getByRole("button", { name: /do it myself/i }).first();
    if (await mine.isVisible()) await mine.click({ timeout: 5_000 });
    await expect(page.locator("[data-fill-sheet]")).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
}

async function targetsAreBigEnough(page: Page) {
  const small = await page.locator("[data-fill-sheet]").evaluate((sheet) =>
    [...sheet.querySelectorAll("button, a[href], input")]
      .filter((el) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.height < 43.5;
      })
      .map((el) => (el.textContent ?? el.getAttribute("aria-label") ?? el.tagName).trim()),
  );
  expect(small).toEqual([]);
}

test("a cancel sheet: asks, changes, copies, and marks done @critical", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  userId = await demoPerson(context, page, baseURL);
  const finding = await findingOf(userId, "subscription_review");

  // Before a yes, the page of its own goes back to the card.
  await page.goto(`/fill/cancel-subscription-email/${finding}`);
  await expect(page).toHaveURL(new RegExp(`/report/${finding}$`));

  await takeDiy(page);
  await expectNoWeLine(page);
  const sheet = page.locator("[data-fill-sheet]");
  await expect(sheet.locator("[data-fill-count]")).toContainText(/^Jane filled \d of \d/);
  await noSidewaysScroll(page);
  await targetsAreBigEnough(page);

  // Sample data: no mail link, no Send, and a plain line saying nothing typed is saved.
  await expect(sheet.getByText("Sample data: nothing you type here is saved.")).toBeVisible();
  await expect(sheet.getByRole("link", { name: /mail app/i })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: /send/i })).toHaveCount(0);

  // A missing question, answered with one labelled box.
  const before = await sheet.locator("[data-fill-count]").innerText();
  const box = sheet.getByLabel(/What name is the .* account under\?/);
  if (await box.count()) {
    await box.fill("Priya Raman");
    await box
      .locator("xpath=ancestor::form")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    // Said once, at the top: not repeated after an answer.
    await expect(sheet.getByText("This is sample data, so nothing is saved.")).toHaveCount(0);
    await expect(sheet.getByText("Sample data: nothing you type here is saved.")).toHaveCount(1);
    await expect(sheet.locator("[data-fill-count]")).not.toHaveText(before);
  }
  // A value changed through its Change button.
  await sheet.getByRole("button", { name: /^Change Name on the account$/ }).click();
  await sheet.getByLabel(/^New value for name on the account$/).fill("Sam Sample");
  await sheet.locator("[data-values]").getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByText("Sam Sample").first()).toBeVisible();
  // A name with digits is refused, in words, and the box keeps what was typed.
  await sheet.getByRole("button", { name: /^Change Name on the account$/ }).click();
  const change = sheet.getByLabel(/^New value for name on the account$/);
  await change.fill("Sam 4111 1111 1111 1111");
  await sheet.locator("[data-values]").getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByRole("alert")).toContainText(/long numbers|Use letters/);
  await expect(change).toHaveValue("Sam 4111 1111 1111 1111");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await noSidewaysScroll(page);

  // Copy puts the message on the clipboard, with the changed name.
  await sheet.getByRole("button", { name: "Copy" }).click();
  await expect(sheet.getByText("Copied")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Subject: Please cancel my");
  expect(copied).toContain("Sam Sample");
  // The e2e account's address is on a reserved domain: never filled in, so Copy carries no internal id.
  expect(copied).not.toMatch(/@[\w.-]*(?:\.test|\.invalid|\.example)\b/);

  // Save as text downloads the whole sheet.
  const download = page.waitForEvent("download");
  await sheet.getByRole("button", { name: "Save as text" }).click();
  expect((await download).suggestedFilename()).toBe("cancel-subscription-email.txt");

  // The page of its own now opens the sheet, and "I did it" marks it done.
  await page.goto(`/fill/cancel-subscription-email/${finding}`);
  await expect(page.locator("[data-fill-sheet]")).toBeVisible();
  await expect(async () => {
    const done = page.locator("[data-fill-sheet]").getByRole("button", { name: "I did it" });
    if (await done.isVisible()) await done.click({ timeout: 5_000 });
    await expect(page.getByText(/You marked this done/)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  // After it, the sheet states what the person's transactions show, as a fact, and the rule that
  // decides it: never "worked", never a promise.
  await page.reload();
  const line = page.locator("[data-check-line]");
  await expect(line).toBeVisible();
  await expect(line).not.toHaveText(/worked|confirmed|we.ll|Jane will/i);
  await expect(page.locator("[data-check-rule]")).toContainText(/dated after/);
});

test("a fee sheet: the fees add up and the bank's own words are kept", async ({
  page,
  context,
  baseURL,
}) => {
  userId = await demoPerson(context, page, baseURL);
  const finding = await findingOf(userId, "bank_fees");
  await page.goto(`/report/${finding}`);
  await takeDiy(page);
  await expectNoWeLine(page);
  const sheet = page.locator("[data-fill-sheet]");
  await expect(sheet.locator("[data-fill-count]")).toContainText(/^Jane filled \d of \d/);
  await expect(sheet.getByText(/The total of these is \$/)).toBeVisible();
  await expect(sheet.getByRole("button", { name: "I sent it" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /send$/i })).toHaveCount(0);
  await noSidewaysScroll(page);
  await targetsAreBigEnough(page);
});

test("a tax sheet: papers and what you told Jane, with no count", async ({
  page,
  context,
  baseURL,
}) => {
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/fill/tax-papers-and-answers/2026");
  const sheet = page.locator("[data-fill-sheet]");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Papers you may be asked for", { exact: true })).toBeVisible();
  await expect(sheet.getByText("What you told Jane", { exact: true })).toBeVisible();
  await expect(sheet.getByText(/Jane filled/)).toHaveCount(0);
  await noSidewaysScroll(page);
  // A year that is not a year is not found.
  await page.goto("/fill/tax-papers-and-answers/1999");
  await expect(page.locator("[data-fill-sheet]")).toHaveCount(0);
});

// Above the sheet the card says what happens in this mode: the person does it. No "We cancel ..." or
// "We ask your bank ..." beside a sheet that has them do it.
async function expectNoWeLine(page: Page) {
  await expect(page.getByRole("heading", { name: "If you do it yourself" })).toBeVisible();
  await expect(page.getByText(/^We (cancel|ask|contact|get|help)\b/)).toHaveCount(0);
}
