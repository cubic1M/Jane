import { expect, test, type Locator } from "@playwright/test";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { seedBalances, twoJumpBalances } from "./chart-people";
import { signInWith } from "./session";

// Founder's walker: with two big moves of similar size in view (+$8,000 and -$8,400 a month apart)
// nothing was shortened and the small days went flat on 1Y and ALL. Both jumps are shortened
// there now: the note shows, the two jumps are the two tallest steps, and a $128 to $138 day is a
// few pixels tall.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(180_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

// The line's vertices, [x, y] each (one per day while the days in view are fewer than the pixels).
const lineVertices = (chart: Locator) =>
  chart
    .locator("path.nw-line")
    .evaluate((p) =>
      [...(p.getAttribute("d") ?? "").matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map((m) => [
        Number(m[1]),
        Number(m[2]),
      ]),
    );

test("two big jumps are both shortened on 1Y and ALL, and small days stay visible", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 });
  else await page.setViewportSize({ width: 1280, height: 800 });
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await seedBalances(user.userId, twoJumpBalances());
  await page.goto("/home");
  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  await chart.locator("[data-show-value]").click();
  for (const [range, days] of [
    [/^1Y/, 360],
    [/^ALL/, 395],
  ] as const) {
    await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: range }).click();
    await expect(chart.locator("[data-net-worth-note]")).toHaveText(
      "Big jumps are drawn smaller here so small ones show.",
    );
    // One day per vertex while the days are fewer than the pixels (a computer).
    if (!isMobile) {
      await expect
        .poll(async () => (await lineVertices(chart)).length)
        .toBeGreaterThanOrEqual(days);
      const vs = await lineVertices(chart);
      const steps = vs
        .slice(1)
        .map((p, i) => Math.abs(p[1] - vs[i][1]))
        .sort((a, b) => b - a);
      // The two jumps are the two tallest; a $128 to $138 day (about two in five) is a few pixels.
      expect(steps[0]).toBeGreaterThan(steps[2] * 3);
      expect(steps[1]).toBeGreaterThan(steps[2] * 3);
      expect(steps[30]).toBeGreaterThanOrEqual(3);
    }
  }
});
