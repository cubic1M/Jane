import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_DATABASE_URL, addPayment, deleteUser, signedInUser } from "./db";
import { SMALL_MOVES_PERSON, founderBalances, seedBalances, seedHistory } from "./chart-people";
import { signInWith } from "./session";
import { demoPerson } from "./demo-person";
import { expectMarchingLine } from "./marching";

// The home hub's net worth chart (founder request: "a graph similar to Robinhood that displays
// your total net worth from beginning of using Jane to present"). A big number with the
// range's change, one line from the first day to today, range chips (ALL first), and
// scrubbing: hover on a computer, drag on a phone, the arrow keys anywhere; letting go returns
// to today.

// On a phone More details is a sheet along the bottom of the screen, all of it in view (QA
// round 9: in the chart it ran off the screen, under the chat's button).
async function expectSheet(page: Page, details: Locator) {
  await expect(details).toHaveAttribute("data-sheet-details", "");
  await expect(details).toBeInViewport({ ratio: 1 });
  const box = (await details.boundingBox())!;
  const screen = page.viewportSize()!;
  expect(box.x).toBeLessThanOrEqual(1);
  expect(box.width).toBeGreaterThanOrEqual(screen.width - 2);
  expect(Math.abs(box.y + box.height - screen.height)).toBeLessThanOrEqual(2);
}

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(180_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

test("the net worth chart scrubs, changes range and returns to today", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/home");

  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  await chart.locator("[data-show-value]").click();
  const number = chart.locator('[data-hub-number="net-worth"]');
  const change = chart.locator("[data-net-worth-change]");
  const today = (await number.textContent()) ?? "";
  expect(today).toMatch(/^-?\$[\d,]+$/);
  // ALL is chosen first, and runs from the sample person's first day (a year of balances).
  const ranges = chart.getByRole("group", { name: "Range" });
  await expect(ranges.getByRole("button", { name: /^ALL/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(change).toContainText(
    /^[▲▼] [+−]\$[\d,]+ \([+−][\d.]+%\) Since [A-Z][a-z]{2} \d{1,2}, \d{4}$/,
  );
  await expect(ranges.getByRole("button", { name: /^1W/ })).toBeVisible();

  // A shorter range: its own change.
  await ranges.getByRole("button", { name: /^1M/ }).click();
  await expect(ranges.getByRole("button", { name: /^1M/ })).toHaveAttribute("aria-pressed", "true");
  await expect(change).toContainText("Past month");
  await expect(number).toHaveText(today);
  await ranges.getByRole("button", { name: /^ALL/ }).click();

  // Scrub to the start of the line: the number and the date follow, then back to today.
  const line = chart.getByRole("slider", { name: /^Net worth/ });
  const box = (await line.boundingBox())!;
  const y = box.y + box.height / 2;
  if (isMobile) {
    // A finger drag, as the phone sends it.
    await line.dispatchEvent("pointerdown", {
      pointerType: "touch",
      pointerId: 7,
      clientX: box.x + box.width / 2,
      clientY: y,
    });
    await line.dispatchEvent("pointermove", {
      pointerType: "touch",
      pointerId: 7,
      clientX: box.x + 4,
      clientY: y,
    });
  } else {
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.move(box.x + 4, y, { steps: 4 });
  }
  await expect(change).toContainText(/[A-Z][a-z]{2} \d+, \d{4}$/);
  await expect(line).not.toHaveAttribute("aria-valuetext", /^Today/);
  if (isMobile) {
    await line.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 7 });
  } else {
    await page.mouse.move(box.x + box.width / 2, box.y - 60);
  }
  await expect(number).toHaveText(today);
  await expect(change).toContainText(/Since [A-Z][a-z]{2} \d{1,2}, \d{4}/);

  // The keyboard: Left steps back a day, End (or Escape) returns to today.
  await line.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(line).toHaveAttribute("aria-valuetext", /^[A-Z][a-z]{2} \d+, \d{4}: /);
  await page.keyboard.press("End");
  await expect(line).toHaveAttribute("aria-valuetext", `Today: ${today}`);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("every day money moved is a dot that opens where the money went, inside the chart", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/home");

  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  // Collapsed too, every movement has a dot (founder: "the graph doesn't show every single
  // movement of the money, and can't click on them"): a sample person's year is far more than
  // the handful of big days marked before, overlapping ones drawn as one.
  const dots = chart.locator("[data-net-worth-dots]");
  await expect(dots).toBeAttached({ timeout: 30_000 });
  expect(Number(await dots.getAttribute("data-movements"))).toBeGreaterThan(50);
  const count = Number(await dots.getAttribute("data-dots"));
  await expect(chart.locator("[data-net-worth-event]")).toHaveCount(0);
  await chart.locator("[data-show-value]").click();

  // The last dot opens the day's summary inside the chart: the date, a line each for what moved
  // the money ("−$1,640 · card payment · Chase ····5003"), net worth then, and that day's
  // transactions.
  await dots.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const card = chart.locator("[data-net-worth-event-card]");
  await expect(card).toBeVisible();
  await expect(card).toContainText(/\d{4}/);
  await expect(card.getByRole("listitem").first()).toHaveText(
    /^([+−]\$[\d,]+|\$[\d,]+ moved) · .+/,
  );
  await expect(card.locator("[data-net-worth-day-worth]")).toHaveText(
    /^Net worth then: −?\$[\d,]+$/,
  );
  await expect(card.locator("[data-net-worth-day-link]")).toHaveAttribute(
    "href",
    /^\/transactions\?(day=\d{4}-\d{2}-\d{2}|from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2})$/,
  );

  // More details: the full breakdown beside it, joined by a dotted line (on a phone a sheet from
  // the bottom of the screen), every movement linked to where to see it.
  await card.getByRole("button", { name: "More details" }).click();
  const details = page.locator("[data-net-worth-event-detail]");
  await expect(details).toBeVisible();
  await expect(details.getByRole("link").first()).toHaveAttribute(
    "href",
    /^\/(transactions|loans|investments|actions)/,
  );
  await expect(details).toContainText(/That day|Together/);
  const area = (await chart.boundingBox())!;
  if (isMobile) {
    await expectSheet(page, details);
  } else {
    await expect(chart.locator("[data-net-worth-connector]")).toBeAttached();
    await expectMarchingLine(chart.locator("[data-net-worth-connector]"));
    // Both stay inside the chart: nothing outside it is covered.
    for (const box of [await card.boundingBox(), await details.boundingBox()]) {
      expect(box!.x).toBeGreaterThanOrEqual(area.x - 1);
      expect(box!.y).toBeGreaterThanOrEqual(area.y - 1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(area.x + area.width + 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(area.y + area.height + 1);
    }
  }
  // Esc shuts both and returns to the dots; a click outside shuts them too.
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(details).toHaveCount(0);
  await expect(dots).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await page.getByRole("heading", { level: 1, name: "Home" }).click({ force: true });
  await expect(card).toHaveCount(0);

  // A shorter range holds only its own days' dots.
  await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: /^1M/ }).click();
  expect(Number(await dots.getAttribute("data-dots"))).toBeLessThanOrEqual(count);
});

test("expanded, every movement has a dot, and zooming in gives each its own", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  userId = await demoPerson(context, page, baseURL);
  await page.goto("/home");

  const chart = page.locator("[data-net-worth-chart]");
  await chart.getByRole("button", { name: /^Expand the net worth chart/ }).click();
  // Every movement in cash: far more than the significant days, overlapping ones drawn as one.
  const dots = chart.locator("[data-net-worth-dots]");
  await expect(dots).toBeAttached({ timeout: 30_000 });
  const all = Number(await dots.getAttribute("data-movements"));
  expect(all).toBeGreaterThan(50);
  expect(Number(await dots.getAttribute("data-dots"))).toBeLessThanOrEqual(all);
  await expect(chart.locator("[data-net-worth-event]")).toHaveCount(0);

  // Zoomed in as far as it goes (the brush's +, all in the chart's own area), every
  // movement in view is its own dot.
  const zoomIn = chart.getByRole("button", { name: "Zoom in" });
  for (let i = 0; i < 12; i++) await zoomIn.click();
  await expect(chart.getByRole("slider", { name: "Days in view" })).toHaveAttribute(
    "aria-valuetext",
    /^[A-Z][a-z]{2} \d{1,2}, \d{4} to [A-Z][a-z]{2} \d{1,2}, \d{4}$/,
  );
  // Back to a day with movements: the brush moves the window along.
  const brush = chart.getByRole("slider", { name: "Days in view" });
  for (let i = 0; i < 40 && Number(await dots.getAttribute("data-movements")) === 0; i++) {
    await brush.focus();
    await page.keyboard.press("ArrowLeft");
  }
  const inView = Number(await dots.getAttribute("data-movements"));
  expect(inView).toBeGreaterThan(0);
  await expect(dots).toHaveAttribute("data-dots", String(inView));

  // The arrow keys move between the dots and Enter opens the one they're on: its box says the
  // same movement the keys announced.
  await dots.focus();
  await page.keyboard.press("ArrowRight");
  const said = (await chart.locator('p[aria-live="polite"]').textContent()) ?? "";
  const line = said.split(": ").slice(1).join(": ");
  await page.keyboard.press("Enter");
  const card = chart.locator("[data-net-worth-event-card]");
  await expect(card).toBeVisible();
  await expect(card.getByRole("listitem").first()).toHaveText(line.split("; ")[0]);
  await card.getByRole("button", { name: "More details" }).click();
  const details = page.locator("[data-net-worth-event-detail]");
  await expect(details).toBeVisible();
  if (isMobile) {
    await expectSheet(page, details);
  } else {
    // Still inside the chart.
    const area = (await chart.boundingBox())!;
    const box = (await details.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 1);
  }
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(details).toHaveCount(0);
});

// The line's vertical extent as a share of the plot's height, the labels on the vertical axis (as
// dollars), and whether today's dot is on the chart.
async function axis(chart: Locator): Promise<{ share: number; ticks: number[]; texts: string[] }> {
  return chart.locator("[data-net-worth-plot]").evaluate((plot) => {
    const h = plot.getBoundingClientRect().height;
    const d = plot.querySelector("path.nw-line")?.getAttribute("d") ?? "";
    const ys = [...d.matchAll(/,([\d.-]+)/g)].map((m) => Number(m[1]));
    const texts = [...plot.querySelectorAll('[data-net-worth-scale="tick"]')].map(
      (t) => t.textContent ?? "",
    );
    return {
      share: (Math.max(...ys) - Math.min(...ys)) / h,
      ticks: texts.map((t) => Number(t.replace(/[^\d-]/g, ""))),
      texts,
    };
  });
}

// Founder, Nov 28: "when I zoom into a part where there's not much change, it's just like the
// entire line is flat, even though I'm spending like $45, $128": the vertical axis fits what is on
// screen, however the chart got there, with no break marks.
test("the axis fits what is on screen: ranges, zoom buttons, keys and the wheel all refit it, and there are no break marks", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  // Ordinary days of $12 to $128 around $30,000, a -$18,000 day 100 days ago, +$9,000 45 days ago.
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await seedHistory(user.userId, SMALL_MOVES_PERSON);
  await page.goto("/home");

  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  await chart.getByRole("button", { name: /^Expand the net worth chart/ }).click();
  await chart.locator("[data-show-value]").click();
  const ranges = chart.getByRole("group", { name: "Range" });
  const noMarks = async () => {
    for (const mark of ["break", "step", "fit"]) {
      await expect(page.locator(`[data-net-worth-${mark}]`)).toHaveCount(0);
    }
  };
  const fitsView = async () => {
    // The scale eases to a fit for a moment, and a label waits off the chart meanwhile: read it
    // once it has settled.
    await expect
      .poll(async () => {
        const a = await axis(chart);
        return a.share > 0.5 && a.ticks.length >= 3;
      })
      .toBe(true);
    const { ticks, texts } = await axis(chart);
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks.length).toBeLessThanOrEqual(5);
    expect(new Set(texts).size).toBe(texts.length);
    return ticks;
  };

  // The whole history: the axis covers the big drop, honestly.
  await noMarks();
  const all = await fitsView();
  expect(Math.max(...all) - Math.min(...all)).toBeGreaterThan(9_000);

  // 1M holds only ordinary days: they fill the height, over a small range of labels.
  await ranges.getByRole("button", { name: /^1M/ }).click();
  await noMarks();
  await expect
    .poll(async () => {
      const t = (await axis(chart)).ticks;
      return Math.max(...t) - Math.min(...t);
    })
    .toBeLessThan(2_000);
  const month = await fitsView();
  expect(Math.max(...month) - Math.min(...month)).toBeLessThan(2_000);
  // 1W: tighter or equal again.
  await ranges.getByRole("button", { name: /^1W/ }).click();
  await fitsView();
  await ranges.getByRole("button", { name: /^ALL/ }).click();
  await expect
    .poll(async () => {
      const t = (await axis(chart)).ticks;
      return Math.max(...t) - Math.min(...t);
    })
    .toBeGreaterThan(9_000);

  // The brush's + and keys: zoomed in on the last stretch, the axis follows, then out again.
  const brush = chart.getByRole("slider", { name: "Days in view" });
  await brush.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("+");
  await page.keyboard.press("End");
  for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowRight");
  await noMarks();
  await expect
    .poll(async () => {
      const t = (await axis(chart)).ticks;
      return Math.max(...t) - Math.min(...t);
    })
    .toBeLessThan(2_000);
  await fitsView();
  await chart.getByRole("button", { name: "Zoom in" }).click();
  await fitsView();
  for (let i = 0; i < 6; i++) await chart.getByRole("button", { name: "Zoom out" }).click();
  await expect
    .poll(async () => {
      const t = (await axis(chart)).ticks;
      return Math.max(...t) - Math.min(...t);
    })
    .toBeGreaterThan(9_000);

  // The wheel (a computer): zooming in on the right edge refits to the small moves.
  if (!isMobile) {
    // The pointer has to be over the plot on screen: expanded, the plot can sit above the fold (at
    // y = -187 once Home's hero row lost two tiles), where the pointer lands on the header instead.
    await chart
      .locator("[data-net-worth-plot]")
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    const plot = (await chart.locator("[data-net-worth-plot]").boundingBox())!;
    await page.mouse.move(plot.x + plot.width - 4, plot.y + plot.height / 2);
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -120);
    await expect
      .poll(async () => {
        const t = (await axis(chart)).ticks;
        return Math.max(...t) - Math.min(...t);
      })
      .toBeLessThan(2_000);
    await fitsView();
    await noMarks();
  }

  // Phone width: nothing runs past the screen sideways.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("a stretch with no change at all draws a line in the middle, with labels that differ", async ({
  context,
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await seedHistory(user.userId, { ...SMALL_MOVES_PERSON, moveMinCents: 0, moveMaxCents: 0 });
  await page.goto("/home");
  const chart = page.locator("[data-net-worth-chart]");
  await chart.locator("[data-show-value]").click();
  // The last month has no move at all (the big days are older).
  await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: /^1M/ }).click();
  await expect.poll(async () => (await axis(chart)).texts.length).toBeGreaterThanOrEqual(3);
  const { texts } = await axis(chart);
  expect(new Set(texts).size).toBe(texts.length);
  const mid = await chart.locator("[data-net-worth-plot]").evaluate((plot) => {
    const h = plot.getBoundingClientRect().height;
    const circle = plot.querySelector("svg circle.fill-current");
    return Number(circle?.getAttribute("cy")) / h;
  });
  expect(mid).toBeGreaterThan(0.1);
  expect(mid).toBeLessThan(0.9);
});

// Founder, Nov 28 (second look): the quiet stretch between two big moves must be zoomable by hand,
// and the axis must follow it. Drag across the chart on a computer, pinch on a phone, Reset goes
// back to the range.
test("zooming into the quiet stretch between two big moves refits the axis; Reset goes back", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await seedHistory(user.userId, SMALL_MOVES_PERSON);
  await page.goto("/home");
  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  await chart.locator("[data-show-value]").click();
  const reset = chart.locator("[data-net-worth-reset]");
  const spread = async () => {
    const t = (await axis(chart)).ticks;
    return Math.max(...t) - Math.min(...t);
  };

  // The whole history: two big moves, the axis covers them, no Reset yet.
  await expect.poll(spread).toBeGreaterThan(9_000);
  await expect(reset).toHaveCount(0);
  const plot = chart.locator("[data-net-worth-plot]");
  await plot.scrollIntoViewIfNeeded();
  const box = (await plot.boundingBox())!;
  const y = box.y + box.height / 2;

  if (isMobile) {
    // Two fingers start together in the quiet stretch and move apart (a pinch out).
    const touch = (type: string, pointerId: number, share: number) =>
      plot.dispatchEvent(type, {
        pointerType: "touch",
        pointerId,
        clientX: box.x + box.width * share,
        clientY: y,
      });
    await touch("pointerdown", 1, 0.5);
    await touch("pointerdown", 2, 0.54);
    await touch("pointermove", 1, 0.32);
    await touch("pointermove", 2, 0.72);
    await touch("pointerup", 1, 0.32);
    await touch("pointerup", 2, 0.72);
  } else {
    await page.mouse.move(box.x + box.width * 0.4, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.52, y, { steps: 6 });
    await expect(chart.locator("[data-net-worth-selection]")).toBeVisible();
    await page.mouse.move(box.x + box.width * 0.64, y, { steps: 6 });
    await page.mouse.up();
  }

  // Only the quiet days are in view: the moves of $12 to $128 fill the height, the labels differ.
  await expect(reset).toBeVisible();
  await expect.poll(spread).toBeLessThan(2_000);
  await expect.poll(async () => (await axis(chart)).share).toBeGreaterThan(0.5);
  const { ticks, texts } = await axis(chart);
  expect(ticks.length).toBeGreaterThanOrEqual(3);
  expect(new Set(texts).size).toBe(texts.length);
  await expect(page.locator("[data-net-worth-break]")).toHaveCount(0);
  // The line never runs under an axis label: it starts to the right of the widest one.
  const clear = await plot.evaluate((el) => {
    const left = el.getBoundingClientRect().left;
    const d = el.querySelector("path.nw-line")?.getAttribute("d") ?? "";
    const firstX = Number(/^M([\d.-]+),/.exec(d)?.[1]);
    const rights = [...el.querySelectorAll('[data-net-worth-scale="tick"]')].map(
      (t) => t.getBoundingClientRect().right - left,
    );
    return firstX - Math.max(...rights);
  });
  expect(clear).toBeGreaterThanOrEqual(0);

  // Reset: the range's whole history again.
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect.poll(spread).toBeGreaterThan(9_000);

  // Keyboard: + zooms in on the chart, 0 resets (the chart has focus).
  await plot.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("+");
  await expect(reset).toBeVisible();
  await page.keyboard.press("0");
  await expect(reset).toHaveCount(0);

  // Page scrolling stays: a vertical swipe is not taken by the chart (touch-action).
  const action = await plot.evaluate((el) => getComputedStyle(el).touchAction);
  expect(action).toContain("pan-y");
});

// Founder, Nov 28 (the line, again): "it didn't show each transaction as a flat line when you
// zoomed in because it was overshadowed by a larger transaction". With an $8,000 day in view, a
// $9 step and a $138 step are both visibly steps, and different; the chart is the line only.
const FOUNDER_DAYS = founderBalances();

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

// The drawn height of each step, by its size in dollars, for the days in view (a run of
// consecutive days: found by matching the line's ups and downs to the balances').
// Every step in view: its dollars and its drawn height.
function stepList(vs: number[][]): { dollars: string; px: number }[] {
  const k = vs.length;
  for (let s = 0; s + k <= FOUNDER_DAYS.length; s++) {
    let ok = true;
    for (let i = 1; i < k && ok; i++) {
      const dv = FOUNDER_DAYS[s + i] - FOUNDER_DAYS[s + i - 1];
      if (Math.sign(dv) !== Math.sign(Math.round((vs[i - 1][1] - vs[i][1]) * 100) / 100))
        ok = false;
    }
    if (!ok) continue;
    const out: { dollars: string; px: number }[] = [];
    for (let i = 1; i < k; i++) {
      out.push({
        dollars: String(Math.abs(FOUNDER_DAYS[s + i] - FOUNDER_DAYS[s + i - 1]) / 100),
        px: Math.abs(vs[i - 1][1] - vs[i][1]),
      });
    }
    return out;
  }
  throw new Error("the line's days were not found in the balances");
}

test("a $9 step and a $138 step both show beside an $8,000 one; the chart is only the line", async ({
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
  await seedBalances(user.userId, FOUNDER_DAYS);
  // Movements around the +$8,000 day, so there are dots to open there.
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  for (const [ago, cents] of [
    [62, 900],
    [61, 13_800],
    [59, 4_500],
  ]) {
    await addPayment(user.userId, {
      date: day(ago),
      amountCents: cents,
      description: "Corner Cafe",
    });
  }
  await page.goto("/home");
  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();

  // Only the line: no Changes switch, no bars, anywhere on the page.
  await expect(page.getByRole("button", { name: "Changes" })).toHaveCount(0);
  await expect(chart.locator("rect[data-net-worth-bar]")).toHaveCount(0);
  await expect(chart.locator("path.nw-line")).toHaveCount(1);
  // Hidden figures: no amounts on the scale, the line the same.
  await expect(chart.locator('[data-net-worth-scale="tick"]')).toHaveCount(0);
  await chart.locator("[data-show-value]").click();
  await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: /^3M/ }).click();
  await expect(chart.locator('[data-net-worth-scale="tick"]').first()).toBeVisible();

  // Zoom into the days around the big one: a drag on a computer, a pinch on a phone.
  const plot = chart.locator("[data-net-worth-plot]");
  await expect.poll(async () => (await lineVertices(chart)).length).toBeGreaterThan(60);
  const all = await lineVertices(chart);
  // The whole 3M view is one scale too: steps in different months, the same pixels per dollar.
  const quarter = stepList(all).filter((p) => p.dollars !== "8000");
  const quarterRate =
    quarter.reduce((a, p) => a + p.px, 0) / quarter.reduce((a, p) => a + Number(p.dollars), 0);
  for (const p of quarter) {
    expect(
      Math.abs(p.px - quarterRate * Number(p.dollars)),
      `3M $${p.dollars}`,
    ).toBeLessThanOrEqual(1);
  }
  const bigAt = all.length - 1 - 60;
  const box = (await plot.boundingBox())!;
  const y = box.y + box.height / 2;
  const a = box.x + all[Math.max(0, bigAt - 5)][0];
  const b = box.x + all[Math.min(all.length - 1, bigAt + 5)][0];
  if (isMobile) {
    const mid = (a + b) / 2;
    const touch = (type: string, id: number, clientX: number) =>
      plot.dispatchEvent(type, { pointerType: "touch", pointerId: id, clientX, clientY: y });
    await touch("pointerdown", 1, mid - 3);
    await touch("pointerdown", 2, mid + 3);
    await touch("pointermove", 1, a);
    await touch("pointermove", 2, b);
    await touch("pointerup", 1, a);
    await touch("pointerup", 2, b);
  } else {
    await page.mouse.move(a, y);
    await page.mouse.down();
    await page.mouse.move((a + b) / 2, y, { steps: 6 });
    await page.mouse.move(b, y, { steps: 6 });
    await page.mouse.up();
  }
  const reset = chart.locator("[data-net-worth-reset]");
  await expect(reset).toBeVisible();
  await expect.poll(async () => (await lineVertices(chart)).length).toBeLessThan(30);
  await expect(chart.locator("[data-net-worth-note]")).toHaveText(
    "Big jumps are drawn smaller here so small ones show.",
  );

  // One scale: every ordinary step is drawn at the same pixels per dollar (within 1 px), so a $138
  // step is 15 times a $9 one wherever it is; the $8,000 jump (its empty gap shortened) is the
  // tallest move.
  const list = stepList(await lineVertices(chart));
  const jump = list.filter((p) => p.dollars === "8000");
  expect(jump.length).toBe(1);
  const ordinary = list.filter((p) => p.dollars !== "8000");
  const dollarsTotal = ordinary.reduce((a, p) => a + Number(p.dollars), 0);
  const rate = ordinary.reduce((a, p) => a + p.px, 0) / dollarsTotal;
  for (const p of ordinary) {
    expect(Math.abs(p.px - rate * Number(p.dollars)), `$${p.dollars} step`).toBeLessThanOrEqual(1);
  }
  expect(jump[0].px).toBeGreaterThan(Math.max(...ordinary.map((p) => p.px)));
  expect(jump[0].px).toBeLessThan(rate * 8000);

  // The dots are still there, on the line, and a click opens where the money went.
  const dots = chart.locator("[data-net-worth-dots]");
  await expect(dots).toBeAttached();
  await dots.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(chart.locator("[data-net-worth-event-card]")).toBeVisible();
  await page.keyboard.press("Escape");

  // The scale's labels stay clear of the line, Reset goes back, nothing scrolls sideways.
  const clear = await plot.evaluate((el) => {
    const left = el.getBoundingClientRect().left;
    const d = el.querySelector("path.nw-line")?.getAttribute("d") ?? "";
    const firstX = Number(/^M([\d.-]+),/.exec(d)?.[1]);
    const rights = [...el.querySelectorAll('[data-net-worth-scale="tick"]')].map(
      (t) => t.getBoundingClientRect().right - left,
    );
    return firstX - Math.max(...rights);
  });
  expect(clear).toBeGreaterThanOrEqual(0);
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect.poll(async () => (await lineVertices(chart)).length).toBeGreaterThan(60);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
