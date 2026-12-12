import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { ownerStamp } from "../src/lib/practice/ids";
import { seedBills } from "./bills-seed";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// Practicing a negotiation on a bill (src/lib/practice, /business/practice): the owner sets two prices,
// picks a practice vendor, and plays the case with its own clock. No company is contacted, and no AI
// is called: a practice vendor desk answers, and the replies are read by rules.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");

const people: string[] = [];
test.afterEach(async () => {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    for (const owner of people) {
      const gone = await client.query("SELECT id FROM users WHERE id LIKE $1", [
        `${ownerStamp(owner)}%`,
      ]);
      for (const row of gone.rows) {
        await client.query("DELETE FROM jobs WHERE payload->>'userId' = $1", [row.id]);
        await client.query("DELETE FROM users WHERE id = $1", [row.id]);
      }
    }
  } finally {
    await client.end();
  }
  while (people.length) await deleteUser(people.pop()!);
});

async function signedIn(context: Parameters<typeof signInWith>[0], baseURL: string | undefined) {
  const user = await signedInUser("user");
  people.push(user.userId);
  await signInWith(context, user.sessionToken, baseURL);
  return user;
}

// The bill's monthly price, as the start page says it.
async function startOn(
  page: import("@playwright/test").Page,
  billId: string,
  desk: string,
  targetShare: number,
  acceptShare: number,
) {
  await page.goto(`/business/practice/new?bill=${billId}`);
  const says = await page.getByText(/The bill says \$[\d,.]+ a month now/).innerText();
  const now = Number(/\$([\d,.]+)/.exec(says)![1]!.replaceAll(",", ""));
  await page.getByLabel("The price you'd like, a month").fill((now * targetShare).toFixed(2));
  await page
    .getByLabel("The most Jane may agree to without asking you, a month")
    .fill((now * acceptShare).toFixed(2));
  await page.getByRole("radio", { name: new RegExp(desk) }).check();
  await page.getByRole("button", { name: "Start the practice" }).click();
  await expect(page).toHaveURL(/\/business\/practice\/trial_practice_/);
}

test("an owner practices, approves an offer that is theirs, and sees the next bill prove it", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [bill] = await seedBills(user.userId, [
    { fixture: "blocks-three-col", vendorName: "AT&T Mobility LLC" },
  ]);
  await page.goto(`/business/bills/${bill}`);
  await page.getByRole("link", { name: "Practice a negotiation" }).click();
  await expect(page.getByText("No company is contacted").first()).toBeVisible();
  await startOn(page, bill!, "Harbor Cable", 0.7, 0.8);

  await expect(page.getByRole("heading", { name: "Practice with Harbor Cable" })).toBeVisible();
  await expect(
    page.getByText("Practice: no company is contacted. This case clears itself after a day."),
  ).toBeVisible();
  // The score isn't shown while the case is open.
  await expect(page.getByRole("heading", { name: "How Jane did" })).toHaveCount(0);

  await page.getByRole("button", { name: "Next step" }).click();
  await expect(page.getByText("Sent the request")).toBeVisible();
  await page.getByRole("button", { name: "Play to the end" }).click();

  // The price is above what Jane may take alone, so the offer is the owner's, with its numbers.
  await expect(page.getByRole("heading", { name: "Harbor Cable made an offer" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next step" })).toHaveCount(0);
  await page.getByText("Read the vendor's reply").first().click();
  await page.getByRole("button", { name: "Approve" }).click();

  await page.getByRole("button", { name: "Play to the end" }).click();
  await expect(page.getByText("Proven on the next bill: the price is lower.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "How Jane did" })).toBeVisible();
  await expect(page.getByText("Every figure Jane wrote was true.")).toBeVisible();
  // Dates in words, US spelling, never 2027-01-13.
  const text = await page.locator("main").innerText();
  expect(text).toMatch(/The next bill, dated [A-Z][a-z]+ \d{1,2}, \d{4}/);
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(text).not.toMatch(/practis/i);
  await expect(page.getByText("Jane stayed inside your limits.")).toBeVisible();
  // Not an admin: no link to the team's page.
  await expect(page.getByRole("link", { name: /team's page/ })).toHaveCount(0);

  // The case is listed on the bill check's front page.
  await page.goto("/business");
  await expect(page.getByRole("link", { name: /Practice with Harbor Cable/ })).toBeVisible();
});

test("a vendor that agrees and doesn't apply it: the next bill says so, and it is back with the owner", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedIn(context, baseURL);
  const [bill] = await seedBills(user.userId, [
    { fixture: "blocks-three-col", vendorName: "AT&T Mobility LLC" },
  ]);
  await startOn(page, bill!, "Pioneer Fiber", 0.7, 0.95);
  await page.getByRole("button", { name: "Play to the end" }).click();
  await expect(page.getByText(/Not applied: the next bill doesn't show the price/)).toBeVisible();
  await expect(page.getByText("Back with you", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How Jane did" })).toBeVisible();
});

test("a practice case is its owner's alone", async ({ context, page, baseURL }) => {
  const owner = await signedIn(context, baseURL);
  const [bill] = await seedBills(owner.userId, [
    { fixture: "blocks-three-col", vendorName: "AT&T Mobility LLC" },
  ]);
  await startOn(page, bill!, "Northgate Business", 0.7, 0.9);
  const address = new URL(page.url()).pathname;
  await context.clearCookies();

  const other = await signedIn(context, baseURL);
  void other;
  const response = await page.goto(address);
  expect(response?.status()).toBe(404);
  // Nor can they start a practice on a bill that isn't theirs.
  const theirs = await page.goto(`/business/practice/new?bill=${bill}`);
  expect(theirs?.status()).toBe(404);
  // A made-up id of the right shape is the same.
  const made = await page.goto(`/business/practice/trial_practice_0123456789ab_${"a".repeat(24)}`);
  expect(made?.status()).toBe(404);
});
