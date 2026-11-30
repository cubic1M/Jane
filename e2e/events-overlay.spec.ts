import { expect, test, type Page } from "@playwright/test";
import {
  E2E_DATABASE_URL,
  addMarketEvent,
  deleteMarketEvent,
  deleteUser,
  signedInUser,
  treatAsDemoBank,
} from "./db";
import { signInWith } from "./session";

// The events overlay (founder, 2026-10-26): its own Events box on the investments page, apart
// from the suggestion dock, shows what's happening now, what the overlay does and how sure it is.
// It is on by default (#792): once the paper account starts, it takes the event's trade by itself,
// which comes up in the trade pop-up as done, with OK. The switch turns it off (open slices stay)
// and back on (no second trade for the same event). Simulated money and demo advice only.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(150_000);

let userId: string | undefined;
let eventKey: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
  if (eventKey) await deleteMarketEvent(eventKey);
});

async function signIn(page: Page, baseURL: string | undefined) {
  const user = await signedInUser("user");
  userId = user.userId;
  await treatAsDemoBank(user.userId);
  await signInWith(page.context(), user.sessionToken, baseURL);
}

// Lean cut 0: the trade pop-up it checks is not mounted; removed with the events overlay in cuts 1 and 2.
test.fixme("the Events box is on by default, takes the event's trade by itself, and the switch turns it off and on", async ({
  page,
  baseURL,
}) => {
  await signIn(page, baseURL);
  eventKey = await addMarketEvent();
  await page.goto("/investments");
  await page.locator("#paper").getByRole("button", { name: "Start paper account" }).click();
  await expect(page.locator("#paper")).toHaveAttribute("data-paper-account", "running", {
    timeout: 60_000,
  });

  // On from the start: what's happening, how sure, and the switch says on.
  const box = page.locator("#events");
  await expect(box).toHaveAttribute("data-events-box", "on");
  await expect(box.getByText("EVENTS", { exact: true })).toBeVisible();
  await expect(box.getByText(/^On by default/)).toBeVisible();
  await expect(box.locator("[data-events-now] li")).toHaveCount(1);
  await expect(box.getByText("A chip boom", { exact: false }).first()).toBeVisible();
  await expect(box.locator("[data-events-confidence]")).toHaveText(/^\d+% sure$/);
  await expect(box.getByText("Demo advice: sample data, not financial advice")).toBeVisible();
  // Not in the suggestion dock.
  await expect(page.locator("[data-card-dock] #events")).toHaveCount(0);
  const toggle = box.getByRole("switch", { name: "Events overlay" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  // It acts by itself after the page is sent: the next view shows the trade it placed.
  await expect(async () => {
    await page.reload();
    await expect(box.locator("[data-events-plan]")).toHaveText(/^→ Did: \+SMH/, {
      timeout: 2_000,
    });
  }).toPass({ timeout: 90_000 });
  await expect(box.locator("[data-events-open]")).toContainText(/SMH|NVDA/);

  // The paper account holds it, and its log says why.
  const bought = page
    .locator("[data-paper-trades] li")
    .filter({ hasText: "Bought" })
    .filter({ hasText: /SMH|NVDA/ });
  await page
    .locator("#paper")
    .getByText(/^Trade log/)
    .click();
  await expect(bought).toHaveCount(1);
  await expect(page.locator("[data-paper-trades]")).toContainText("A chip boom");

  // The trade pop-up says it was done, once: OK puts it away.
  const popup = page.getByRole("complementary", { name: "Trade alert" });
  await expect(popup).toBeVisible();
  await expect(popup.getByText("Trade · Events · Done for you")).toBeVisible();
  await expect(popup.locator("[data-trade-headline]")).toHaveText(
    /^✓ Events: added [\d.]+% in (SMH|NVDA)$/,
  );
  await expect(popup.getByText(/^\d+% sure$/)).toBeVisible();
  await popup.getByRole("button", { name: "OK" }).click();
  await expect(popup).toHaveCount(0);

  // Off: no new slices, and the open one stays until its exit.
  await toggle.click();
  await expect(box.locator("[data-events-note]")).toHaveText(
    "Off. Open slices stay until their exit; no new ones.",
    { timeout: 30_000 },
  );
  await expect(box).toHaveAttribute("data-events-box", "off", { timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(box.locator("[data-events-open]")).toContainText(/SMH|NVDA/);

  // On again: the same event isn't traded twice.
  await toggle.click();
  await expect(box.locator("[data-events-note]")).toHaveText(/^On\. /, { timeout: 60_000 });
  await expect(box).toHaveAttribute("data-events-box", "on", { timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await page
    .locator("#paper")
    .getByText(/^Trade log/)
    .click();
  await expect(bought).toHaveCount(1);
  await expect(page.getByRole("complementary", { name: "Trade alert" })).toHaveCount(0);
});

test("the Events box is never empty: what it watches, and what happened or that nothing did", async ({
  page,
  baseURL,
}) => {
  await signIn(page, baseURL);
  await page.goto("/investments");
  await page.locator("#paper").getByRole("button", { name: "Start paper account" }).click();
  await expect(page.locator("#paper")).toHaveAttribute("data-paper-account", "running", {
    timeout: 60_000,
  });
  const box = page.locator("#events");
  await expect(box.locator("[data-events-watching]")).toHaveText(
    // The person's own time, never UTC (debugger 11-14).
    /^Watching 6 sources · (last checked [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M(?! UTC)|first check under way)/,
  );
  // Either the events of the last five days, or a plain line that nothing big happened.
  await expect(box.locator("[data-events-now]")).toBeVisible();
  await expect(box.locator("[data-events-now]")).not.toHaveText("");
  // The track record is a tap away.
  await expect(box.locator("[data-events-record]")).toHaveCount(1);
});
