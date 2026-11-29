import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NetWorthChart } from "./net-worth-chart";

// Mobile pass (founder, 11-16). What the server sends is what a slow phone shows until the page
// wakes, and it drew the chart for a 640 px screen: 260 px tall and past the card's edge. The
// server's chart is marked not yet measured, which keeps it out of sight at the height it will
// have on that screen (190 px on a phone) until it knows its width.

const points = [
  { date: "2026-10-01", cents: 120_000 },
  { date: "2026-10-15", cents: 135_000 },
  { date: "2026-11-01", cents: 128_000 },
];

describe("the net worth chart before the page wakes", () => {
  it("is marked not yet measured", () => {
    const html = renderToStaticMarkup(<NetWorthChart points={points} />);
    expect(html).toMatch(/<div[^>]*class="nw-area[^"]*"[^>]*data-unmeasured=""/);
    expect(html).toMatch(/<div[^>]*data-net-worth-plot=""[^>]*data-unmeasured=""/);
  });

  // Founder, Nov 28: with a big step in view the small ones were flat lines. The line then says,
  // in one sentence, that big jumps are drawn smaller; an ordinary view says nothing.
  it("says so when a big step is drawn smaller so the small ones show, and only then", () => {
    const day = (n: number) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);
    const walk = (steps: number[]) => {
      let c = 3_000_000;
      return [3_000_000, ...steps].map((s, i) => ({ date: day(i), cents: i === 0 ? c : (c += s) }));
    };
    const small = [900, 13_800, -300, 4_500, -900, 12_800, 300, -13_800];
    const big = renderToStaticMarkup(
      <NetWorthChart points={walk([...small, 800_000, ...small])} />,
    );
    expect(big).toContain("Big jumps are drawn smaller here so small ones show.");
    // Two big moves of similar size (+$8,000, then -$8,400) are both shortened: the note shows.
    const two = renderToStaticMarkup(
      <NetWorthChart
        points={walk([...small, 800_000, ...small, ...small, -1_600_000, ...small])}
      />,
    );
    expect(two).toContain("Big jumps are drawn smaller here so small ones show.");
    const ordinary = renderToStaticMarkup(
      <NetWorthChart points={walk([2_000, 4_000, 6_000, -3_000, 5_000, -2_000, 4_000])} />,
    );
    expect(ordinary).not.toContain("drawn smaller");
    // Founder's walker: ordinary days of $3 to $138 (the largest 15 times the median, no day
    // dominating) are not squeezed: the plain fit, no note.
    const quiet = renderToStaticMarkup(
      <NetWorthChart
        points={walk([900, 900, 900, 13_800, 900, -300, -900, 4_500, -13_800, 300])}
      />,
    );
    expect(quiet).not.toContain("drawn smaller");
  });

  it("which keeps it out of sight, at a phone's height on a phone", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(css).toMatch(/\.nw-box\[data-unmeasured\]\s*\{\s*visibility: hidden;/);
    expect(css).toMatch(/\.nw-box\[data-unmeasured\]\s*\{\s*height: 190px !important;/);
  });
});
