import { expect, test, type Page } from "@playwright/test";
import { analyticsNames, seedBills } from "./bills-seed";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { LETTER_ACCOUNT, letterRows, makeLetterable, recordsHold } from "./letters-seed";
import { signInWith } from "./session";

// The permission letter (src/lib/letters, /business/letters): a business signs a letter so Jane may speak
// to its provider about one account. Nothing here contacts anyone and no Claude is called.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");

const people: string[] = [];
test.afterEach(async () => {
  while (people.length) await deleteUser(people.pop()!);
});

async function setUp(context: Parameters<typeof signInWith>[0], baseURL: string | undefined) {
  const user = await signedInUser("user");
  people.push(user.userId);
  await signInWith(context, user.sessionToken, baseURL);
  const [bill] = await seedBills(user.userId, [{ fixture: "monthly-november" }]);
  await makeLetterable(bill);
  return { user, bill };
}

async function fill(page: Page, over: Partial<Record<string, string>> = {}) {
  const values: Record<string, string> = {
    "Business address": "12 Elm St, Springfield, CA 94000",
    "The full account number": LETTER_ACCOUNT,
    "Your full name": "Pat Owner",
    "Your title": "Owner",
    "Your phone": "415-555-0100",
    ...over,
  };
  for (const [label, value] of Object.entries(values))
    await page.getByLabel(label, { exact: false }).first().fill(value);
}

test("a person reads the whole letter, signs it, prints it and ends it", async ({
  context,
  page,
  baseURL,
}) => {
  const { user, bill } = await setUp(context, baseURL);
  await page.goto(`/business/letters/new?bill=${bill}`);
  await expect(page.getByRole("heading", { name: "A permission letter" })).toBeVisible();
  await expect(page.getByText("Jane does not contact real vendors yet.").first()).toBeVisible();
  await expect(page.getByText("Jane never asks you for that code.")).toBeVisible();
  // Nothing on the form asks for a code.
  expect(
    await page.locator("input[name]").evaluateAll((els) => els.map((e) => e.getAttribute("name"))),
  ).not.toEqual(expect.arrayContaining([expect.stringMatching(/pin|passcode|password|security/i)]));

  await fill(page);
  await page.getByRole("button", { name: "Read the letter" }).click();
  const letter = page.getByRole("region", { name: "The letter" });
  await expect(letter).toContainText("account number 881244700931, ending 0931");
  await expect(letter).toContainText("By typing my name I sign this letter.");
  await expect(letter).toContainText(
    "Jane never asks for or gives a password, PIN or security code.",
  );

  // Signing needs the ticks and the name again.
  await page.getByRole("button", { name: "Sign the letter" }).click();
  await expect(page.locator("main p[role=alert]")).toContainText("authorised");
  await page.getByLabel("I am authorised to sign for this business.").check();
  await page.getByLabel("I agree to sign electronically.").check();
  await page.getByLabel("Type your full name again to sign").fill("Pat Owner");
  await page.getByRole("button", { name: "Sign the letter" }).click();

  await expect(page).toHaveURL(/\/business\/letters\/[A-Za-z0-9_-]+$/);
  const signed = page.getByRole("article", { name: "The signed letter" });
  await expect(signed).toContainText("Signed: Pat Owner");
  await expect(page.getByText(/In force until the end of/)).toBeVisible();
  await expect(page.getByText("kept as a record until you delete your account")).toBeVisible();
  await expect(page.getByRole("button", { name: "Print this letter" })).toBeVisible();

  // The record: the number only encrypted, and in no audit or analytics row.
  const [row] = await letterRows(user.userId);
  expect(JSON.stringify({ ...row, account_number_enc: "" })).not.toContain("881244700931");
  expect(String(row.account_number_enc)).not.toContain("881244700931");
  expect(String(row.text)).toContain("{ACCOUNT}");
  for (const secret of ["881244700931", "8812 4470 0931", "Pat Owner", "12 Elm St"])
    expect(await recordsHold(user.userId, secret), secret).toBe(false);
  await expect
    .poll(() => analyticsNames(user.userId))
    .toEqual(expect.arrayContaining(["business_letter_started", "business_letter_signed"]));

  // The list has it; ending asks first, then ends at once.
  await page.goto("/business/letters");
  await expect(page.getByRole("link", { name: /account ending 0931/ })).toBeVisible();
  await page.getByRole("link", { name: /account ending 0931/ }).click();
  await page.getByRole("button", { name: "End this permission" }).click();
  await expect(page.getByText("End this permission now?")).toBeVisible();
  await page.getByRole("button", { name: "Yes, end it" }).click();
  await expect(page.getByText(/^Ended /)).toBeVisible();
  await expect(page.getByRole("button", { name: "End this permission" })).toHaveCount(0);
  await expect(page.getByRole("article", { name: "The signed letter" })).not.toContainText(
    "881244700931",
  );
  await page.goto("/business/letters");
  await expect(page.getByText(/Ended /)).toBeVisible();
});

test("the wrong account number makes no letter, and does not echo the number", async ({
  context,
  page,
  baseURL,
}) => {
  const { user, bill } = await setUp(context, baseURL);
  await page.goto(`/business/letters/new?bill=${bill}`);
  await fill(page, { "The full account number": "8812 4470 0932" });
  await page.getByRole("button", { name: "Read the letter" }).click();
  await expect(page.locator("main p[role=alert]")).toHaveText(
    "That is not the account number on this bill.",
  );
  expect(await page.locator("main").innerText()).not.toContain("881244700932");
  expect(await letterRows(user.userId)).toHaveLength(0);
});

test("another person's bill and letter are not found", async ({ context, page, baseURL }) => {
  const { bill } = await setUp(context, baseURL);
  const other = await signedInUser("user");
  people.push(other.userId);
  await signInWith(context, other.sessionToken, baseURL);
  const response = await page.goto(`/business/letters/new?bill=${bill}`);
  expect(response?.status()).toBe(404);
  const missing = await page.goto("/business/letters/not-a-letter");
  expect(missing?.status()).toBe(404);
});
