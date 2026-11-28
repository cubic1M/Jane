import { describe, expect, it } from "vitest";
import { CHANGE_EXPONENT, DAY_BARS_MAX_DAYS, WEEK_BARS_MAX_DAYS } from "@/config/net-worth-changes";
import { BAR_FLOOR_PX } from "@/config/net-worth-changes";
import {
  barBox,
  bucketChanges,
  changeExponent,
  changeScale,
  periodFor,
  shortDollars,
  squash,
  barLabel,
} from "./net-worth-changes";

// The Changes view (founder, Nov 28: "9 dollar spending and 138 looks the same because compared to
// net worth it's only a flat line"): one bar per period, on a compressed scale.

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
const series = (changes: number[], start = 2_000_000) => {
  let c = start;
  return [start, ...changes].map((v, i) => ({ date: day(i), cents: i === 0 ? c : (c += v) }));
};

describe("periodFor", () => {
  it("picks day, week and month by the days on screen", () => {
    expect(periodFor(1)).toBe("day");
    expect(periodFor(DAY_BARS_MAX_DAYS)).toBe("day");
    expect(periodFor(DAY_BARS_MAX_DAYS + 1)).toBe("week");
    expect(periodFor(WEEK_BARS_MAX_DAYS)).toBe("week");
    expect(periodFor(WEEK_BARS_MAX_DAYS + 1)).toBe("month");
  });
});

describe("bucketChanges", () => {
  const points = series([-900, 13_800, -4_500, 0, 6_000, -12_800, 100]);

  it("makes a bar of each day: its point less the one before", () => {
    const bars = bucketChanges(points, 0, 7, "day");
    expect(bars.map((b) => b.change)).toEqual([-900, 13_800, -4_500, 0, 6_000, -12_800, 100]);
    expect(bars[1].endCents).toBe(points[2].cents);
    expect(bars[1].endIndex).toBe(2);
  });

  it("gives the first day on screen the change from the day before it", () => {
    const bars = bucketChanges(points, 3, 4, "day");
    expect(bars.map((b) => b.change)).toEqual([-4_500, 0]);
  });

  it("groups a week from Monday, summing its days", () => {
    // 2026-01-01 is a Thursday: Fri to Sun is one bar, then Mon to Sun the next.
    const bars = bucketChanges(points, 0, 7, "week");
    expect(bars.map((b) => b.from)).toEqual([day(1), day(4)]);
    expect(bars[0].change).toBe(points[3].cents - points[0].cents);
    expect(bars[1].to).toBe(day(7));
    expect(bars.reduce((s, b) => s + b.change, 0)).toBe(points[7].cents - points[0].cents);
  });

  it("groups a month", () => {
    const long = series(Array.from({ length: 70 }, () => 100));
    const bars = bucketChanges(long, 0, 70, "month");
    expect(bars.map((b) => b.from.slice(0, 7))).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(bars.reduce((s, b) => s + b.change, 0)).toBe(7_000);
  });

  it("has no bars for one point or none", () => {
    expect(bucketChanges(series([]), 0, 0)).toEqual([]);
    expect(bucketChanges([], 0, 0)).toEqual([]);
  });

  it("words the periods", () => {
    const d = (x: string) => `D${x}`;
    const m = (x: string) => `M${x}`;
    const [w] = bucketChanges(points, 0, 7, "week");
    expect(barLabel(w, d, m)).toBe("Week of D2025-12-29");
    const [one] = bucketChanges(points, 0, 7, "day");
    expect(barLabel(one, d, m)).toBe(`D${day(1)}`);
    const [mo] = bucketChanges(points, 0, 7, "month");
    expect(barLabel(mo, d, m)).toBe("M2026-01");
  });
});

describe("the changes scale", () => {
  const bar = (change: number) => ({
    period: "day" as const,
    from: "2026-01-01",
    to: "2026-01-01",
    endIndex: 1,
    endCents: 0,
    change,
  });
  const height = (bars: ReturnType<typeof bar>[], cents: number, h = 260) => {
    const s = changeScale(bars, h);
    return Math.abs(s.y(cents) - s.zero);
  };
  // The founder's kind of days: -$18,000 and +$9,000 among ordinary $9 to $138 days.
  const all = [-1_800_000, 900_000, -900, 13_800, -4_500, 6_000, -12_800].map(bar);

  it("shows a $9, a $138 and an $18,000 change as clearly different heights", () => {
    const nine = height(all, 900);
    const big = height(all, 13_800);
    const huge = height(all, -1_800_000);
    expect(nine).toBeGreaterThanOrEqual(3);
    expect(big).toBeGreaterThanOrEqual(3 * nine);
    expect(huge).toBeGreaterThan(big * 3);
    // The biggest stays inside the padding at the chart's edge.
    const s = changeScale(all, 260);
    expect(s.y(-1_800_000)).toBeLessThanOrEqual(260 - 14 + 0.001);
    expect(s.y(900_000)).toBeGreaterThanOrEqual(14 - 0.001);
  });

  it("is the same size up and down, with up above zero", () => {
    const s = changeScale(all, 260);
    expect(s.y(5_000)).toBeLessThan(s.zero);
    expect(s.y(-5_000)).toBeGreaterThan(s.zero);
    expect(s.zero - s.y(5_000)).toBeCloseTo(s.y(-5_000) - s.zero, 6);
  });

  it("labels real amounts: powers of ten with room when compressed, even steps when linear", () => {
    const big = changeScale(all, 260);
    expect(big.exponent).toBeLessThan(1);
    expect(big.ticks.length).toBeGreaterThanOrEqual(2);
    for (const t of big.ticks) {
      // A power of ten, or a side's biggest change ($18,000 down, $9,000 up).
      if (Math.abs(t) === 1_800_000 || Math.abs(t) === 900_000) continue;
      expect(Math.log10(Math.abs(t) / 100) % 1).toBeCloseTo(0, 9);
      expect(Math.abs(big.y(t) - big.zero)).toBeGreaterThanOrEqual(18);
    }
    // A quiet stretch is linear: even steps, in the range of the bars.
    const quiet = changeScale([-900, 13_800, 6_000].map(bar), 260);
    expect(quiet.exponent).toBe(1);
    expect(quiet.ticks).toEqual([12_000, 8_000, 4_000, -900]); // -$9 is the drop side's label
  });

  it("picks the exponent from the bars: linear when the typical bar reads, down to the floor when not", () => {
    // Two quiet weeks of $18 to $126 days: linear, a $126 bar is 7 times an $18 bar.
    const quiet = [7_726, 3_582, 3_168, -5_945, 12_652, -7_752, -3_423, -1_800].map(bar);
    expect(changeExponent(quiet, 260)).toBe(1);
    const q = changeScale(quiet, 260);
    const ratio = Math.abs(q.y(12_652) - q.zero) / Math.abs(q.y(1_800) - q.zero);
    expect(ratio).toBeCloseTo(12_652 / 1_800, 5);
    // With an $18,000 day in view, ordinary days are compressed, between the floor and linear, and a
    // $9 bar is still 3px.
    const e = changeExponent(all, 260);
    expect(e).toBeGreaterThanOrEqual(CHANGE_EXPONENT);
    expect(e).toBeLessThan(0.6);
    // A far bigger outlier hits the floor and goes no lower.
    const wild = [...all, bar(-900_000_000)];
    expect(changeExponent(wild, 260)).toBe(CHANGE_EXPONENT);
    // Nothing moved: linear.
    expect(changeExponent([bar(0)], 260)).toBe(1);
    expect(changeExponent([], 260)).toBe(1);
    // In between: some outlier compresses a little, not all the way.
    const some = [...quiet, bar(400_000)];
    const mid = changeExponent(some, 260);
    expect(mid).toBeGreaterThan(CHANGE_EXPONENT);
    expect(mid).toBeLessThan(1);
  });

  it("does not stretch a tiny wobble into a cliff, and keeps zero when nothing moved", () => {
    expect(height([bar(200)], 200)).toBeLessThan(70);
    const flat = changeScale([bar(0), bar(0)], 260);
    expect(flat.zero).toBeCloseTo(130, 6);
    const none = changeScale([], 260);
    expect(none.zero).toBeCloseTo(130, 6);
    expect(Number.isFinite(none.y(500))).toBe(true);
  });

  it("is one bar for a single change, all equal changes the same height", () => {
    const equal = [bar(5_000), bar(5_000)];
    expect(height(equal, 5_000)).toBeGreaterThan(50);
    expect(squash(0)).toBe(0);
    expect(squash(-5_000)).toBe(-squash(5_000));
  });

  it("labels a small side too: rises to $1,400, drops only to -$137, on a phone", () => {
    const days = [140_000, 90_000, 60_000, 40_000, 25_000, 9_000, -13_700, -4_000, -900, 3_000].map(
      bar,
    );
    for (const h of [120, 160, 190, 260]) {
      const s = changeScale(days, h);
      expect(s.ticks.some((t) => t > 0)).toBe(true);
      expect(
        s.ticks.some((t) => t < 0),
        `height ${h}`,
      ).toBe(true);
      // The labels' boxes (10 px tall, at labelTop) never touch each other or the "$0" label
      // (just under the zero line), and stay inside the chart.
      const boxes = [...s.ticks.map((t) => s.labelTop(t)), s.zero + 2].sort((a, b) => a - b);
      for (let i = 1; i < boxes.length; i++)
        expect(boxes[i] - boxes[i - 1]).toBeGreaterThanOrEqual(10);
      expect(boxes[0]).toBeGreaterThanOrEqual(0);
      expect(boxes[boxes.length - 1] + 10).toBeLessThanOrEqual(h);
    }
  });

  it("labels both sides of zero at any height, each at a true, uncrowded height", () => {
    // Two huge months and many tiny ones, on a short chart: no power of ten may fit, yet each side
    // with bars gets a label.
    const months = [-840_200, 832_000, 300, -400, 1_200, -2_500, 800].map(bar);
    for (const h of [90, 120, 190, 260]) {
      const s = changeScale(months, h);
      expect(s.ticks.some((t) => t > 0)).toBe(true);
      expect(s.ticks.some((t) => t < 0)).toBe(true);
      for (const t of s.ticks) expect(Math.abs(s.y(t) - s.zero)).toBeGreaterThanOrEqual(18);
      for (let i = 1; i < s.ticks.length; i++) {
        expect(Math.abs(s.y(s.ticks[i - 1]) - s.y(s.ticks[i]))).toBeGreaterThanOrEqual(18);
      }
    }
    // The biggest change on each side is labelled when there is room: rounded down to two figures.
    expect(changeScale(months, 260).ticks).toEqual(expect.arrayContaining([830_000, -840_000]));
    // Only one side has bars: only that side is labelled.
    expect(changeScale([5_000, 9_000].map(bar), 190).ticks.every((t) => t > 0)).toBe(true);
  });
});

describe("barBox", () => {
  const scale = { zero: 100, y: (c: number) => 100 - c / 100 / 10 };
  it("draws no bar for no change", () => {
    expect(barBox(scale, 0)).toEqual({ top: 100, h: 0, floored: false });
  });
  it("draws every other change at least the floor tall, up for a rise and down for a drop", () => {
    const up = barBox(scale, 300);
    expect(up.h).toBe(BAR_FLOOR_PX);
    expect(up.top + up.h).toBe(100);
    expect(up.floored).toBe(true);
    const down = barBox(scale, -300);
    expect(down.top).toBe(100);
    expect(down.h).toBe(BAR_FLOOR_PX);
  });
  it("leaves a tall bar as the scale draws it, and never draws a bigger change shorter", () => {
    expect(barBox(scale, 50_000)).toEqual({ top: 50, h: 50, floored: false });
    const sizes = [100, 300, 900, 4_000, 30_000, 90_000].map((c) => barBox(scale, -c).h);
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
  });
});

describe("shortDollars", () => {
  it("writes a phone's labels short and true", () => {
    expect(shortDollars(0)).toBe("$0");
    expect(shortDollars(95_000)).toBe("$950");
    expect(shortDollars(100_000)).toBe("$1k");
    expect(shortDollars(-840_000)).toBe("-$8.4k");
    expect(shortDollars(1_000_000)).toBe("$10k");
    expect(shortDollars(250_000_000)).toBe("$2.5M");
  });
});
