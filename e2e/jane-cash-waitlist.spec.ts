import { expect, test, type Locator, type Page } from "@playwright/test";
import { Client } from "pg";
import {
  JANE_CASH_JOIN_LABEL,
  JANE_CASH_JOINED,
  JANE_CASH_NOTE,
  type JaneCashFrom,
} from "../src/config/jane-cash";
import { E2E_DATABASE_URL, addIdleCash, deleteUser, signedInUser } from "./db";
import { demoPerson } from "./demo-person";
import { signInWith } from "./session";
import { holds, hydrated } from "./waits";

// The Jane Cash waitlist (spec step 298), outside the chat: "Join the Jane Cash waitlist" wherever
// an idle-cash finding shows, a tap of its own that answers nothing, and a box on /report for every
// real person whose accounts Jane has read. A real account's card and plan item offer it beside
// "Show me how", with no Yes or No and nothing of "our team"; on the demo bank's card it leaves the
// best option, Yes and No as they were. One tap joins, and the card stays where it was, unanswered,
// saying so, after a reload too; /report's box says so until the person leaves, and isn't there the
// next time.
//
// Not @critical (the PR's slots are taken).

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
// The demo bank's first scan alone can take 150 s (e2e/demo-person.ts).
test.setTimeout(240_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
  userId = undefined;
});

// What a card's page says in place of its buttons once it's answered.
const ANSWERED = /^(You chose|You've already answered)/;

// Whatever the page sends to /api/decisions from now on: a join never answers the card.
function decisionsSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/decisions")) sent.push(r.url());
  });
  return sent;
}

// One tap on a join: its own route, saying where it was tapped, and the joined line in its place.
async function tapJoin(page: Page, block: Locator, from: JaneCashFrom) {
  const join = block.getByRole("button", { name: JANE_CASH_JOIN_LABEL, exact: true });
  // The page's script answers the tap: one before it has loaded would do nothing.
  await hydrated(join);
  const answered = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && new URL(r.url()).pathname === "/api/jane-cash/waitlist",
  );
  await join.click();
  const response = await answered;
  expect(response.request().postDataJSON()).toEqual({ from });
  expect(await response.json()).toEqual({ ok: true, added: true });
  await expect(block.getByRole("status")).toHaveText(JANE_CASH_JOINED);
  await expect(join).toHaveCount(0);
}

test.describe("a real account", () => {
  let findingId: string;

  test.beforeEach(async ({ context, baseURL }) => {
    const user = await signedInUser("user");
    userId = user.userId;
    findingId = await addIdleCash(user.userId);
    await signInWith(context, user.sessionToken, baseURL);
  });

  test("the idle-cash card has the join at its foot, and a tap leaves the card unanswered", async ({
    page,
  }) => {
    const decisions = decisionsSent(page);
    await page.goto(`/report/${findingId}`);
    const main = page.locator("main");
    await expect(main.getByRole("heading", { level: 1 })).toContainText("more cash than");
    const block = main.locator("[data-jane-cash-join]");
    const join = block.getByRole("button", { name: JANE_CASH_JOIN_LABEL, exact: true });
    await expect(join).toBeVisible();
    await expect(join).toHaveAccessibleDescription(JANE_CASH_NOTE);
    await expect(block.getByText(JANE_CASH_NOTE, { exact: true })).toBeVisible();
    // At the card's foot: the last thing in it, after its buttons and never among them.
    expect(
      await block.evaluate((el) => {
        const card = el.closest("article");
        const buttons = card?.querySelector("[data-decision-buttons]");
        return (
          card?.lastElementChild === el &&
          !!buttons &&
          !buttons.contains(el) &&
          Boolean(buttons.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      }),
    ).toBe(true);
    // Read-only: "Show me how" stays where it is, and nobody acts for them.
    const show = main.getByRole("button", { name: /^Show me how/ });
    await expect(show).toBeVisible();
    await expect(main.getByRole("button", { name: "Yes, do this for me" })).toHaveCount(0);
    await expect(main.getByText(/our team/i)).toHaveCount(0);

    await tapJoin(page, block, "card");
    // Still unanswered: Show me how is there to tap, and nothing was decided.
    await expect(show).toBeEnabled();
    expect(decisions).toEqual([]);

    // A reload keeps the joined line, and the card is still the person's to answer.
    await page.reload();
    await expect(block).toHaveText(JANE_CASH_JOINED);
    await expect(join).toHaveCount(0);
    await expect(show).toBeVisible();
    await expect(main.getByText(ANSWERED)).toHaveCount(0);
    expect(decisions).toEqual([]);
  });

  test("its plan item has the join beside Show me how, with no Yes or No", async ({ page }) => {
    const decisions = decisionsSent(page);
    await page.goto("/plan");
    // The plan opens with the three that matter most; the rest are behind "more".
    const more = page.locator("[data-plan-more]:not([open]) > summary");
    if (await more.count()) await more.click();
    const item = page.locator(`[data-plan-item="${findingId}"]`);
    const show = item.getByRole("link", { name: /^Show me how/ });
    const block = item.locator("[data-jane-cash-join]");
    const join = block.getByRole("button", { name: JANE_CASH_JOIN_LABEL, exact: true });
    await expect(show).toBeVisible();
    await expect(join).toBeVisible();
    await expect(join).toHaveAccessibleDescription(JANE_CASH_NOTE);
    // Read-only: no Yes or No, nothing of the team, and the join on a line of its own after Show
    // me how, not in its row.
    await expect(item.getByRole("button", { name: /^(Yes|No)/ })).toHaveCount(0);
    await expect(item.getByText(/our team/i)).toHaveCount(0);
    expect(
      await item.evaluate((li) => {
        const link = [...li.querySelectorAll("a")].find((a) =>
          a.textContent?.startsWith("Show me how"),
        );
        const line = li.querySelector("[data-jane-cash-join]");
        return (
          !!link &&
          !!line &&
          !link.parentElement?.contains(line) &&
          Boolean(link.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      }),
    ).toBe(true);

    await tapJoin(page, block, "plan");
    // Still the person's to do: Show me how is there, still no Yes or No, and nothing was decided.
    await expect(show).toBeVisible();
    await expect(item.getByRole("button", { name: /^(Yes|No)/ })).toHaveCount(0);
    expect(decisions).toEqual([]);

    await page.reload();
    if (await more.count()) await more.click();
    await expect(block).toHaveText(JANE_CASH_JOINED);
    await expect(show).toBeVisible();
  });
});

// The demo bank's idle-cash finding (e2e/fill-sheet.spec.ts's query).
async function idleCashOf(user: string): Promise<string> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM findings WHERE user_id = $1 AND type::text = $2 ORDER BY created_at LIMIT 1",
      [user, "idle_cash"],
    );
    if (!rows[0]) throw new Error("the demo person has no idle_cash finding");
    return rows[0].id;
  } finally {
    await client.end();
  }
}

test("the demo bank's idle-cash card: the join leaves the best option, Yes and No as they were", async ({
  context,
  page,
  baseURL,
}) => {
  userId = await demoPerson(context, page, baseURL);
  const decisions = decisionsSent(page);
  await page.goto(`/report/${await idleCashOf(userId)}`);
  const main = page.locator("main");
  const block = main.locator("[data-jane-cash-join]");
  await expect(
    block.getByRole("button", { name: JANE_CASH_JOIN_LABEL, exact: true }),
  ).toBeVisible();
  // Yes and No, under the best option when the card compares options, or on their own.
  const answers = main.locator("[data-decision-buttons]");
  const yes = answers.getByRole("button", { name: /^Yes\b/ });
  const no = answers.getByRole("button", { name: /^No\b/ });
  await expect(yes).toBeEnabled();
  await expect(no).toBeEnabled();
  // The option picked: Jane's pick, already selected, when there is a best option.
  const picked = () =>
    main
      .locator('input[type="radio"][name="switchTo"]')
      .evaluateAll((radios) =>
        radios.flatMap((r) =>
          (r as HTMLInputElement).checked ? [(r as HTMLInputElement).value] : [],
        ),
      );
  const before = await picked();

  await tapJoin(page, block, "card");
  // Nothing chosen: the same option picked, Yes and No neither marked nor greyed, no Revert, and
  // nothing sent to /api/decisions.
  expect(await picked()).toEqual(before);
  await expect(answers.locator("button[aria-pressed]")).toHaveCount(0);
  await expect(answers.getByRole("button", { name: /^Revert/ })).toHaveCount(0);
  await expect(yes).toBeEnabled();
  await expect(no).toBeEnabled();
  expect(decisions).toEqual([]);

  // After a reload the card is still unanswered, with the joined line.
  await page.reload();
  await expect(block).toHaveText(JANE_CASH_JOINED);
  await expect(yes).toBeEnabled();
  await expect(main.getByText(ANSWERED)).toHaveCount(0);
  expect(decisions).toEqual([]);
});

// Whether the person is on the list, read straight from the table.
async function onList(user: string): Promise<boolean> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT 1 FROM jane_cash_waitlist WHERE user_id = $1", [
      user,
    ]);
    return rows.length > 0;
  } finally {
    await client.end();
  }
}

// A real person whose statement Jane has read, with nothing found: a CSV account and one charge,
// and the first scan done. No idle cash, so nothing but /report's box offers them the waitlist.
async function addReadStatement(user: string): Promise<void> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO accounts (id, user_id, source, name, type, subtype, current_balance_cents, updated_at)
       VALUES ($1, $2, 'csv', 'Everyday Checking', 'depository', 'checking', 287533, now())`,
      [`a${id}`, user],
    );
    await client.query(
      `INSERT INTO transactions (id, user_id, account_id, source, dedupe_key, date, amount_cents, description, pending, updated_at)
       VALUES ($1, $2, $3, 'csv', $1, current_date - 3, 1799, 'PAYPAL *NETFLIX', false, now())`,
      [`t${id}`, user, `a${id}`],
    );
    await client.query(
      `UPDATE users SET first_detection_at = now(), first_scan_done_at = now() WHERE id = $1`,
      [user],
    );
  } finally {
    await client.end();
  }
}

test("/report's box: a real person with no idle cash joins from it, and it's gone next time", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await addReadStatement(user.userId);
  await signInWith(context, user.sessionToken, baseURL);
  const decisions = decisionsSent(page);

  await page.goto("/report");
  const main = page.locator("main");
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
  const box = main.locator("[data-jane-cash-join]");
  const join = box.getByRole("button", { name: JANE_CASH_JOIN_LABEL, exact: true });
  await expect(box).toHaveCount(1);
  await expect(join).toBeVisible();
  await expect(join).toHaveAccessibleDescription(JANE_CASH_NOTE);
  await expect(box.getByText(JANE_CASH_NOTE, { exact: true })).toBeVisible();
  // Below the report, above the accounts Jane read, as the trial feedback box sits.
  expect(
    await box.evaluate((el) => {
      const accounts = [...document.querySelectorAll("main summary")].find((s) =>
        s.textContent?.startsWith("Accounts we read"),
      );
      return (
        !!accounts &&
        Boolean(el.compareDocumentPosition(accounts) & Node.DOCUMENT_POSITION_FOLLOWING)
      );
    }),
  ).toBe(true);
  // Opening /report joined nobody.
  expect(await onList(user.userId)).toBe(false);

  await tapJoin(page, box, "report");
  expect(await onList(user.userId)).toBe(true);
  // The page refreshes behind the tap; the box keeps saying so, with nothing to tap.
  await holds(async () => {
    expect(await box.getByText(JANE_CASH_JOINED, { exact: true }).count()).toBe(1);
    expect(await box.getByRole("button").count()).toBe(0);
  }, 2_500);

  // The next time, the box isn't there.
  await page.reload();
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(main.locator("[data-jane-cash-join]")).toHaveCount(0);
  await expect(main.getByRole("button", { name: JANE_CASH_JOIN_LABEL })).toHaveCount(0);
  expect(decisions).toEqual([]);
});
