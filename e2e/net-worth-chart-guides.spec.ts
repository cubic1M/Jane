import { expect, test } from "@playwright/test";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { seedBalances } from "./chart-people";
import { framesDrawn } from "./waits";
import { signInWith } from "./session";

// Founder's walker, a student: "the chart's $0 line drawn below the chart, across the range
// buttons". Small balances near zero, a stretch below it, one big deposit; and one who never
// reaches $0. On every range, nothing the chart draws passes the plot's bottom edge or touches the
// range buttons.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(180_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

// A wave of a few hundred dollars around `base`, then one $8,000 deposit 50 days ago.
function studentBalances(base: number): number[] {
  const days = 200;
  const out: number[] = [];
  let c = base;
  for (let i = 0; i <= days; i++) {
    c += Math.round(Math.sin(i / 14) * 3_000) + (i % 3 === 0 ? 900 : -400);
    if (i === days - 50) c += 800_000;
    out.push(c);
  }
  return out;
}

for (const [who, base] of [
  ["a student who goes below $0 and back", -10_000],
  ["a student who never reaches $0", 400_000],
] as const) {
  test(`${who}: nothing is drawn outside the plot, on any range`, async ({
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
    await seedBalances(user.userId, studentBalances(base));
    await page.goto("/home");
    const chart = page.locator("[data-net-worth-chart]");
    await expect(chart).toBeVisible();
    await chart.locator("[data-show-value]").click();
    const range = chart.getByRole("group", { name: "Range" });
    let sawZero = 0;
    // Every range chip this history has (a 200-day history has no 1Y).
    const chips = await range.getByRole("button").count();
    expect(chips).toBeGreaterThanOrEqual(3);
    for (let r = 0; r < chips; r++) {
      await range.getByRole("button").nth(r).click();
      // The scale eases for a moment: let it settle.
      for (let f = 0; f < 20; f++) await framesDrawn(page);
      const seen = await chart.evaluate((el) => {
        const plot = el.querySelector("[data-net-worth-plot]")!.getBoundingClientRect();
        const buttons = el
          .querySelector('[role="group"][aria-label="Range"]')!
          .getBoundingClientRect();
        const drawn = [
          ...el.querySelectorAll(
            "[data-net-worth-zero], [data-net-worth-scale], [data-net-worth-plot] circle, [data-net-worth-plot] line, path.nw-line",
          ),
        ].map((e) => {
          const b = e.getBoundingClientRect();
          return {
            what: e.getAttribute("data-net-worth-scale") ?? e.tagName,
            top: b.top,
            bottom: b.bottom,
          };
        });
        return {
          plotTop: plot.top,
          plotBottom: plot.bottom,
          buttonsTop: buttons.top,
          drawn,
          zero: el.querySelectorAll("[data-net-worth-zero]").length,
        };
      });
      sawZero += seen.zero;
      for (const d of seen.drawn) {
        expect(d.bottom, `${who} ${r} ${d.what} bottom`).toBeLessThanOrEqual(seen.plotBottom + 1);
        expect(d.top, `${who} ${r} ${d.what} top`).toBeGreaterThanOrEqual(seen.plotTop - 6);
        expect(d.bottom, `${who} ${r} ${d.what} vs range buttons`).toBeLessThanOrEqual(
          seen.buttonsTop,
        );
      }
    }
    // The one who never reaches $0 has no $0 guide at all; the other has one on a range.
    if (base > 0) expect(sawZero).toBe(0);
    else expect(sawZero).toBeGreaterThan(0);
  });
}
