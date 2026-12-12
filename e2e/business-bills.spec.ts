import { expect, test } from "@playwright/test";
import { analyticsNames, billRow, seedBills, setStatus } from "./bills-seed";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// The bill check (src/lib/bills, /business): a business gives Jane one bill and sees what was found.
// The server has no Claude key, so a bill is never really read here: the reports come from the made-up
// bills in src/lib/bills/fixtures, read, checked and run through the rules by the real code, and
// written to the scratch database (e2e/bills-seed.ts).

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");

const PDF = "src/lib/bills/fixtures/cable-three-page/bill.pdf";
const people: string[] = [];
test.afterEach(async () => {
  while (people.length) await deleteUser(people.pop()!);
});

async function signedIn(context: Parameters<typeof signInWith>[0], baseURL: string | undefined) {
  const user = await signedInUser("user");
  people.push(user.userId);
  await signInWith(context, user.sessionToken, baseURL);
  return user;
}

// Two bills of one account: October (read from a photo, the price lower) and November.
const TWO_MONTHS = [
  {
    fixture: "blocks-three-col",
    vendorName: "AT&T Mobility LLC",
    billDate: "2026-10-17",
    asPicture: true,
    quoteChanges: [["Nov 18 - Dec 17", "Oct 18 - Nov 17"]],
    change: (a: { header: object; lines: { description: string; amount: string }[] }) => {
      const internet = a.lines.find((l) => l.description === "Internet 50 Promotional Offer")!;
      internet.amount = "54.99";
      // The bill's own total goes down with it, as a real one would.
      const header = a.header as { newCharges: string };
      header.newCharges = (parseFloat(header.newCharges) - 10).toFixed(2);
    },
  },
  // The promotion on this bill ends in 40 days, wherever the calendar is.
  { fixture: "blocks-three-col", vendorName: "AT&T Mobility LLC", promoInDays: 40 },
];

test("a person gives Jane a bill, and is told plainly when it can't be read", async ({
  context,
  page,
  baseURL,
}) => {
  await signedIn(context, baseURL);
  await page.goto("/business");
  await expect(page.getByRole("heading", { name: "Check a phone or internet bill" })).toBeVisible();
  await page.locator("input[type=file]").setInputFiles(PDF);
  await page.getByRole("button", { name: "Check this bill" }).click();

  // Taken to the bill, which shows it being read; with no key to read it with, it ends plainly.
  await expect(page).toHaveURL(/\/business\/bills\/[A-Za-z0-9_-]+$/);
  await expect(page.getByText("Jane could not read this file.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Try reading it again" })).toBeVisible();

  // The list has it; deleting it empties the list.
  await page.goto("/business");
  await expect(page.getByRole("link", { name: /bill\.pdf|Couldn't read/ })).toBeVisible();
  await page.getByRole("link", { name: /Couldn't read/ }).click();
  await page.getByRole("button", { name: "Delete this bill" }).click();
  await expect(page).toHaveURL(/\/business$/);
  await expect(page.getByRole("heading", { name: "Your bills" })).toHaveCount(0);
});

test("the same file sent twice opens the first", async ({ context, page, baseURL }) => {
  await signedIn(context, baseURL);
  await page.goto("/business");
  await page.locator("input[type=file]").setInputFiles(PDF);
  await page.getByRole("button", { name: "Check this bill" }).click();
  await expect(page).toHaveURL(/\/business\/bills\/[A-Za-z0-9_-]+$/);
  const first = page.url();
  await page.goto("/business");
  await page.locator("input[type=file]").setInputFiles(PDF);
  await page.getByRole("button", { name: "Check this bill" }).click();
  await expect(page).toHaveURL(first);
  await page.goto("/business");
  await expect(page.locator("section[aria-label='Your bills'] li")).toHaveCount(1);
});

test("a report lists what may be worth a look, each with how sure Jane is and the line it came from", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [, november] = await seedBills(user.userId, TWO_MONTHS as never);
  await page.goto(`/business/bills/${november}`);

  await expect(
    page.getByRole("heading", { level: 2, name: /things on this bill may be worth a look/ }),
  ).toBeVisible();
  const findings = page.locator("section[aria-label='What Jane found'] > ul > li");
  expect(await findings.count()).toBeGreaterThanOrEqual(3);
  for (const text of await findings.allInnerTexts()) expect(text).toMatch(/Jane is \d+% sure/);
  await expect(page.getByText("A late fee of $9.99 is on this bill")).toBeVisible();

  // Each opens to the line on the bill it rests on, with its page.
  const late = findings.filter({ hasText: "A late fee" });
  await late.getByText("Show on the bill").click();
  await expect(late.getByText(/Late payment charge/)).toBeVisible();
  await expect(late.getByText(/Page 2/)).toBeVisible();

  // The report never tells the business what to do.
  const text = (await page.locator("main").innerText()).toLowerCase();
  for (const banned of [
    "you should",
    "switch to",
    "cancel your",
    "file a dispute",
    "you will save",
  ]) {
    expect(text).not.toContain(banned);
  }
  await expect.poll(() => analyticsNames(user.userId)).toContain("business_report_viewed");
});

test("'Let Jane handle it' records the interest and does nothing else", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [, november] = await seedBills(user.userId, TWO_MONTHS as never);
  await page.goto(`/business/bills/${november}`);
  const late = page
    .locator("section[aria-label='What Jane found'] > ul > li")
    .filter({ hasText: "A late fee" });
  await late.getByRole("button", { name: "Let Jane handle it" }).click();
  await expect(late.getByText("Thanks. Jane has noted it.")).toBeVisible();
  await expect.poll(() => analyticsNames(user.userId)).toContain("business_handle_clicked");
  const row = await billRow(november);
  expect(row?.handle_clicked_at).not.toBeNull();
  expect(row?.status).toBe("read");
});

test("a bill with nothing wrong says so, and what was and wasn't checked", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [clean] = await seedBills(user.userId, [{ fixture: "cable-three-page" }]);
  await page.goto(`/business/bills/${clean}`);
  await expect(
    page.getByRole("heading", {
      level: 2,
      name: "Jane checked this bill and found nothing to flag.",
    }),
  ).toBeVisible();
  await page.getByText("What Jane checked").click();
  await expect(page.getByText("The lines add up to the charges the bill states.")).toBeVisible();
  await page.getByText("What Jane could not check").click();
  await expect(page.getByText(/need the bill before from the same account/)).toBeVisible();
  await page.getByText("Everything Jane read").click();
  await expect(page.getByRole("cell", { name: /Business Internet 300 Mbps/ })).toBeVisible();
});

test("a reading Jane could not check makes no findings and says why", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [bad] = await seedBills(user.userId, [
    { fixture: "cable-three-page", change: (a) => void a.lines.pop() },
  ]);
  await page.goto(`/business/bills/${bad}`);
  await expect(
    page.getByRole("heading", { level: 2, name: /couldn't check this reading/ }),
  ).toBeVisible();
  await expect(page.getByText(/do not add up to the total on the bill/)).toBeVisible();
  await expect(page.getByText(/Jane is \d+% sure/)).toHaveCount(0);
});

test("a bill being read shows its progress, then its report without a reload", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [bill] = await seedBills(user.userId, [{ fixture: "cable-three-page" }]);
  await setStatus(bill, "reading");
  await page.goto(`/business/bills/${bill}`);
  await expect(page.getByRole("heading", { name: "Jane is reading this bill." })).toBeVisible();
  await expect(page.getByText("Reading", { exact: true })).toBeVisible();
  await setStatus(bill, "read");
  await expect(
    page.getByRole("heading", {
      level: 2,
      name: "Jane checked this bill and found nothing to flag.",
    }),
  ).toBeVisible({ timeout: 20_000 });
});

test("the original can be downloaded by its owner and nobody else", async ({
  context,
  page,
  baseURL,
  browser,
}) => {
  const user = await signedIn(context, baseURL);
  const [bill] = await seedBills(user.userId, [{ fixture: "cable-three-page" }]);
  const mine = await page.request.get(`/api/business/bills/${bill}/file`);
  expect(mine.status()).toBe(200);
  expect(mine.headers()["content-type"]).toBe("application/pdf");
  expect(mine.headers()["content-disposition"]).toMatch(/^attachment/);
  expect((await mine.body()).subarray(0, 5).toString()).toBe("%PDF-");

  const stranger = await browser.newContext({ baseURL });
  const other = await signedInUser("user");
  people.push(other.userId);
  await signInWith(stranger, other.sessionToken, baseURL);
  const theirs = await stranger.newPage();
  expect((await theirs.request.get(`/api/business/bills/${bill}/file`)).status()).toBe(404);
  expect((await theirs.goto(`/business/bills/${bill}`))?.status()).toBe(404);
  await stranger.close();
});

test("someone not signed in is sent to sign in", async ({ page }) => {
  await page.goto("/business");
  await expect(page).toHaveURL(/\/login/);
});

test("the pages fit a phone: nothing runs off the screen", async ({ context, page, baseURL }) => {
  const user = await signedIn(context, baseURL);
  const [, november] = await seedBills(user.userId, TWO_MONTHS as never);
  for (const path of ["/business", `/business/bills/${november}`]) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});
