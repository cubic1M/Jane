import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { SMALL_MOVES_PERSON, seedHistory } from "./chart-people";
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
    await expect.poll(async () => (await axis(chart)).share).toBeGreaterThan(0.5);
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

// Founder, Nov 28 (third look): "9 dollar spending and 138 looks the same because compared to
// networth it's only a flat line". The Changes view draws one bar per period of how much net worth
// moved, on a compressed scale with the real amounts as labels, so a $9 bar and a $138 bar differ
// without zooming and an $18,000 day does not flatten them.
type BarBox = { change: number; h: number; top: number; bottom: number };
async function bars(chart: Locator): Promise<{ list: BarBox[]; plot: number; period: string }> {
  return chart.locator("[data-net-worth-plot]").evaluate((plot) => {
    const top = plot.getBoundingClientRect().top;
    const list = [...plot.querySelectorAll("rect[data-net-worth-bar]")].map((r) => {
      const b = r.getBoundingClientRect();
      return {
        change: Number(r.getAttribute("data-change")),
        h: b.height,
        top: b.top - top,
        bottom: b.bottom - top,
      };
    });
    const period = plot.querySelector("[data-net-worth-bars]")?.getAttribute("data-period") ?? "";
    return { list, plot: plot.getBoundingClientRect().height, period };
  });
}

// The bars' scale has finished easing to its fit (the eased power equals the fitted one).
async function settled(chart: Locator) {
  await expect
    .poll(async () =>
      chart
        .locator("[data-net-worth-bars]")
        .evaluate((g) => g.getAttribute("data-exponent") === g.getAttribute("data-fit")),
    )
    .toBe(true);
}

// Every pair of bars where one changed 12 times or more than the other: the bigger one is at least
// 3 times taller (12 ** 0.45 is 3.06, the scale's own promise).
function expectOrdered(list: BarBox[]) {
  const real = list.filter((b) => b.change !== 0);
  for (const a of real) {
    for (const b of real) {
      if (Math.abs(a.change) >= 12 * Math.abs(b.change)) {
        // A bar on the 3 px drawing floor is taller than its scale says, so only "not shorter".
        if (b.h <= 3.01) expect(a.h).toBeGreaterThanOrEqual(b.h);
        else expect(a.h).toBeGreaterThanOrEqual(3 * b.h * 0.97);
      }
    }
  }
}

test("the Changes view shows how big each period's move is: $9 and $138 differ with an $18,000 day in view", async ({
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
  const view = chart.getByRole("group", { name: "Chart view" });
  // The line is the default.
  await expect(view.getByRole("button", { name: "Net worth" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(chart.locator("path.nw-line")).toHaveCount(1);
  await expect(chart.locator("rect[data-net-worth-bar]")).toHaveCount(0);

  await view.getByRole("button", { name: "Changes" }).click();
  await expect(view.getByRole("button", { name: "Changes" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(chart.locator("path.nw-line")).toHaveCount(0);
  await expect(chart.locator("[data-net-worth-caption]")).toContainText("labels show real amounts");

  // ALL (150 days): a bar a week. The -$18,000 week is the tallest and inside the plot; every week
  // with a real move is visible; no break marks, no clipping.
  await expect.poll(async () => (await bars(chart)).list.length).toBeGreaterThan(15);
  await settled(chart);
  const all = await bars(chart);
  expect(all.period).toBe("week");
  const tallest = all.list.reduce((a, b) => (b.h > a.h ? b : a));
  expect(tallest.change).toBeLessThan(-1_700_000);
  expect(tallest.top).toBeGreaterThanOrEqual(0);
  expect(tallest.bottom).toBeLessThanOrEqual(all.plot);
  for (const b of all.list.filter((x) => Math.abs(x.change) >= 500)) {
    expect(b.h).toBeGreaterThanOrEqual(Math.abs(b.change) >= 3_000 && !isMobile ? 3 : 2);
  }
  expectOrdered(all.list);
  // The $18,000 week is in view: compressed, and the caption says so.
  await expect(chart.locator("[data-net-worth-caption]")).toContainText("drawn a little larger");
  await expect(page.locator("[data-net-worth-break]")).toHaveCount(0);
  // The labels are real dollar amounts, powers of ten, both sides of zero.
  const texts = await chart.locator('[data-net-worth-scale="tick"]').allTextContents();
  expect(texts.length).toBeGreaterThanOrEqual(3);
  for (const t of texts) expect(t).toMatch(/^[-−]?\$[\d,.]+[kM]?$/);
  expect(texts.some((t) => /^[-−]/.test(t))).toBe(true);
  expect(texts.some((t) => !/^[-−]/.test(t))).toBe(true);

  // 3M: a bar a day (the +$9,000 day is in view, the -$18,000 one is not): every real day is
  // plain, and the dollar-sized days differ by size.
  await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: /^3M/ }).click();
  await expect.poll(async () => (await bars(chart)).period).toBe("day");
  await settled(chart);
  const days = await bars(chart);
  for (const b of days.list.filter((x) => Math.abs(x.change) >= 500)) {
    expect(b.h).toBeGreaterThanOrEqual(isMobile ? 2 : 3);
  }
  expectOrdered(days.list);

  // The last month holds only ordinary days: the scale is linear (no compression, the caption
  // says so) and a bar is as many times taller as the day is bigger.
  await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: /^1M/ }).click();
  await expect(chart.locator("[data-net-worth-caption]")).not.toContainText(
    "drawn a little larger",
  );
  await expect(chart.locator("[data-net-worth-caption]")).toContainText("One bar per day");
  await expect.poll(async () => (await bars(chart)).list.length).toBeGreaterThan(20);
  await settled(chart);
  const month = (await bars(chart)).list.filter((b) => b.change !== 0);
  const big = month.reduce((a, b) => (Math.abs(b.change) > Math.abs(a.change) ? b : a));
  const small = month.reduce((a, b) => (Math.abs(b.change) < Math.abs(a.change) ? b : a));
  expect(big.h / small.h).toBeGreaterThan((Math.abs(big.change) / Math.abs(small.change)) * 0.9);
  expect(big.h / small.h).toBeLessThan((Math.abs(big.change) / Math.abs(small.change)) * 1.1);
  await chart.getByRole("group", { name: "Range" }).getByRole("button", { name: /^3M/ }).click();
  await expect.poll(async () => (await bars(chart)).list.length).toBeGreaterThan(60);

  // Zoomed in the scale refits: the biggest day there fills much of the height.
  const plot = chart.locator("[data-net-worth-plot]");
  await plot.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("+");
  await expect(chart.locator("[data-net-worth-reset]")).toBeVisible();
  await expect.poll(async () => (await bars(chart)).list.length).toBeLessThan(25);
  const quiet = await bars(chart);
  expect(Math.max(...quiet.list.map((b) => b.h))).toBeGreaterThan(quiet.plot * 0.2);
  await page.keyboard.press("0");

  // A drag across bars zooms to exactly those bars (a computer).
  if (!isMobile) {
    const before = (await bars(chart)).list.length;
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(chart.locator("[data-net-worth-reset]")).toBeVisible();
    await expect.poll(async () => (await bars(chart)).list.length).toBeLessThan(before / 2);
    await chart.locator("[data-net-worth-reset]").click();
    await expect.poll(async () => (await bars(chart)).list.length).toBe(before);
  }

  // Arrow keys step bar by bar: the period, the change and the net worth at its end.
  await plot.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(chart.locator("[data-net-worth-step]")).toContainText(/[+−]\$[\d,]+ that day/);
  // One more to the right is the last bar (still selected); one more is back to today.
  await page.keyboard.press("ArrowRight");
  await expect(chart.locator("[data-net-worth-step]")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(chart.locator("[data-net-worth-step]")).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(chart.locator("[data-net-worth-change]")).toContainText(
    /[A-Z][a-z]{2} \d{1,2}, \d{4}/,
  );
  await expect(chart.locator('[data-hub-number="net-worth"]')).toHaveText(/^-?\$[\d,]+$/);

  // The choice is remembered on this device.
  await page.reload();
  await expect(chart).toBeVisible();
  await expect(
    chart.getByRole("group", { name: "Chart view" }).getByRole("button", { name: "Changes" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await bars(chart)).list.length).toBeGreaterThan(15);
  // And back to the line.
  await chart.getByRole("button", { name: "Net worth", exact: true }).click();
  await expect(chart.locator("path.nw-line")).toHaveCount(1);
  await page.reload();
  await expect(chart.locator("path.nw-line")).toHaveCount(1);
  // No horizontal scroll on the page.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

// Founder, Nov 28 (fourth look): on a phone the Changes view showed only "$0" with ±$8,000 months,
// and a $3 to $25 change was under a pixel. Axis labels at every width, and a drawing floor.
const FOUNDERS_MONTHS = {
  baseCents: 3_000_000,
  days: 520,
  moveMinCents: 100,
  moveMaxCents: 900,
  steps: [
    { daysAgo: 300, cents: -840_200 },
    { daysAgo: 150, cents: 832_000 },
    { daysAgo: 20, cents: -12_800 },
    { daysAgo: 12, cents: 13_800 },
  ],
};

// "$8.4k", "-$1,000", "$950" in cents.
function labelCents(text: string): number {
  const m = /^([-−])?\$([\d,.]+)([kM])?$/.exec(text.trim());
  if (!m) throw new Error(`not a dollar label: ${text}`);
  const unit = m[3] === "k" ? 1_000 : m[3] === "M" ? 1_000_000 : 1;
  return Math.round(Number(m[2].replaceAll(",", "")) * unit * 100) * (m[1] ? -1 : 1);
}

test("the Changes view labels both sides of zero and draws every real change at least 3 px, at any width", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 });
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await seedHistory(user.userId, FOUNDERS_MONTHS);
  await page.goto("/home");
  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  await chart.locator("[data-show-value]").click();
  await chart.getByRole("button", { name: "Changes" }).click();
  const caption = chart.locator("[data-net-worth-caption]");

  for (const range of ["ALL", "1Y", "3M", "1M"]) {
    await chart
      .getByRole("group", { name: "Range" })
      .getByRole("button", { name: new RegExp(`^${range}`) })
      .click();
    await expect.poll(async () => (await bars(chart)).list.length).toBeGreaterThan(10);
    await settled(chart);
    const { list } = await bars(chart);

    // The zero line and a real amount above and below it, in order of height, none crowded.
    const labels = await chart
      .locator('[data-net-worth-scale="tick"]')
      .evaluateAll((els) =>
        els.map((e) => ({ text: e.textContent ?? "", top: e.getBoundingClientRect().top })),
      );
    expect(labels.length, `${range} labels`).toBeGreaterThanOrEqual(2);
    const cents = labels.map((l) => labelCents(l.text));
    expect(cents.some((c) => c > 0)).toBe(true);
    expect(cents.some((c) => c < 0)).toBe(true);
    const byHeight = [...labels.keys()].sort((p, q) => labels[p].top - labels[q].top);
    for (let i = 1; i < byHeight.length; i++) {
      expect(cents[byHeight[i - 1]]).toBeGreaterThan(cents[byHeight[i]]);
      expect(labels[byHeight[i]].top - labels[byHeight[i - 1]].top).toBeGreaterThanOrEqual(10);
    }
    // No label is bigger than the biggest bar of its side: the labels are real amounts.
    const rise = Math.max(...list.map((b) => b.change));
    const drop = Math.max(...list.map((b) => -b.change));
    expect(Math.max(...cents)).toBeLessThanOrEqual(rise);
    expect(-Math.min(...cents)).toBeLessThanOrEqual(drop);
    await expect(chart.locator('[data-net-worth-scale="zero"]')).toHaveText("$0");
    // A phone's labels are short.
    if (isMobile) for (const l of labels) expect(l.text.length).toBeLessThanOrEqual(6);

    // The floor: every real change is at least 3 px, a zero change nothing, bigger is never shorter.
    for (const b of list) {
      if (b.change === 0) expect(b.h).toBe(0);
      else expect(b.h, `${range} ${b.change}`).toBeGreaterThanOrEqual(2.99);
    }
    const real = list
      .filter((b) => b.change !== 0)
      .sort((p, q) => Math.abs(p.change) - Math.abs(q.change));
    for (let i = 1; i < real.length; i++) {
      expect(real[i].h).toBeGreaterThanOrEqual(real[i - 1].h - 0.01);
    }
    // Rises sit above the zero line, drops under it.
    const plotTop = await chart
      .locator("[data-net-worth-plot]")
      .evaluate((p) => p.getBoundingClientRect().top);
    const zero = await chart
      .locator("[data-net-worth-zero]")
      .evaluate((e, top) => e.getBoundingClientRect().top - top, plotTop);
    for (const b of real) {
      if (b.change > 0) expect(b.bottom).toBeLessThanOrEqual(zero + 1);
      else expect(b.top).toBeGreaterThanOrEqual(zero - 1);
    }
    // The caption stays true, and says when small changes are drawn larger.
    if (real.some((b) => b.h < 3.5)) {
      await expect(caption).toContainText("drawn a little larger");
      await expect(caption).toContainText("labels show real amounts");
    }
    // Few words: two short sentences.
    expect(((await caption.textContent()) ?? "").length).toBeLessThanOrEqual(150);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${range} overflow`).toBeLessThanOrEqual(0);
  }

  // Hover or tap still says the exact amount, not the drawn height.
  await chart.locator("[data-net-worth-plot]").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(chart.locator("[data-net-worth-step]")).toContainText(/[+−]\$[\d,]+ that day/);
});

// Founder's walker (phone): rises to about $1,400, drops only to about -$100. The small side must
// still have a label, clear of "$0" and of the other labels, in every range.
test("a side with bars always has a label, even when its bars are short next to the other side's", async ({
  context,
  page,
  baseURL,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 });
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await seedHistory(user.userId, {
    baseCents: 3_000_000,
    days: 520,
    moveMinCents: 4_000,
    moveMaxCents: 13_000,
    steps: [
      { daysAgo: 200, cents: 100_000 },
      { daysAgo: 60, cents: 120_000 },
      { daysAgo: 12, cents: 140_000 },
      { daysAgo: 5, cents: -10_000 },
    ],
  });
  await page.goto("/home");
  const chart = page.locator("[data-net-worth-chart]");
  await expect(chart).toBeVisible();
  await chart.locator("[data-show-value]").click();
  await chart.getByRole("button", { name: "Changes" }).click();
  for (const range of ["1M", "3M", "1Y", "ALL"]) {
    await chart
      .getByRole("group", { name: "Range" })
      .getByRole("button", { name: new RegExp(`^${range}`) })
      .click();
    await expect.poll(async () => (await bars(chart)).list.length).toBeGreaterThan(10);
    await settled(chart);
    const { list } = await bars(chart);
    const labels = await chart.locator("[data-net-worth-scale]").evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { text: e.textContent ?? "", top: r.top, bottom: r.bottom };
      }),
    );
    const amounts = labels.filter((l) => l.text !== "$0").map((l) => labelCents(l.text));
    if (list.some((b) => b.change > 0)) {
      expect(
        amounts.some((c) => c > 0),
        `${range} rises`,
      ).toBe(true);
    }
    if (list.some((b) => b.change < -99)) {
      expect(
        amounts.some((c) => c < 0),
        `${range} drops`,
      ).toBe(true);
    }
    // No two labels (the "$0" one included) overlap.
    const sorted = [...labels].sort((a, b) => a.top - b.top);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].top, `${range} labels overlap`).toBeGreaterThanOrEqual(
        sorted[i - 1].bottom - 0.5,
      );
    }
  }
});

// Founder, Nov 28: the line's readout shows the day's change as well as the level.
test("scrubbing the net worth line shows that day's change", async ({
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
  await chart.locator("[data-show-value]").click();
  const plot = chart.locator("[data-net-worth-plot]");
  await plot.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(chart.locator("[data-net-worth-step]")).toContainText(/[+−]\$[\d,]+ that day/);
});
