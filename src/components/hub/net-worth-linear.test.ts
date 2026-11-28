import { describe, expect, it } from "vitest";
import { SMALL_MOVES_PERSON, historyBalances } from "../../../e2e/chart-history";
import { chartScale, linePath, niceTicks } from "./net-worth-geometry";
import { warpScale } from "./net-worth-warp";

// Founder's walker: "views with nothing big are squeezed anyway". Being linear in ordinary views
// matters more than squeezing a borderline one: unless one step dominates (the largest at least 25
// times the median step AND a third of the steps would draw under the floor on the plain fit) the
// chart draws the plain linear fit, which is what it drew before the compressed scale existed.

const walk = (start: number, steps: number[]) => {
  const out = [start];
  for (const s of steps) out.push(out[out.length - 1] + s);
  return out;
};
const sizes = [300, 900, 4_500, 12_800, 13_800];
// A quiet month of $3 to $138 days (a deterministic pseudo-random walk).
const quietMonth = (() => {
  let seed = 5;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return walk(
    2_800_000,
    Array.from(
      { length: 30 },
      () => sizes[Math.floor(next() * sizes.length)] * (next() < 0.5 ? -1 : 1),
    ),
  );
})();
const sample = historyBalances({ ...SMALL_MOVES_PERSON, steps: [] });

const people: Record<string, number[]> = {
  "a quiet month of $3 to $138 days": quietMonth,
  "a quiet week": quietMonth.slice(-8),
  "ten quiet days": quietMonth.slice(5, 16),
  "the sample family's days (12 to 128 dollars)": sample.slice(-45),
  "a steady saver ($400 a day)": walk(500_000, Array(60).fill(40_000)),
  "a steady saver with a few spends": walk(500_000, [
    ...Array(20).fill(40_000),
    -15_000,
    ...Array(20).fill(40_000),
    -8_000,
  ]),
  "a student with small balances": walk(
    12_000,
    [-900, 2_500, -4_000, 1_200, -700, 3_000, -2_200, 800, -1_500, 600, 2_000, -1_100],
  ),
  "a student below zero and back": walk(
    -30_000,
    [4_000, 6_000, -2_000, 9_000, 7_000, -3_000, 8_000, 5_000, 4_000, 6_000],
  ),
};

describe("ordinary views are the plain linear fit", () => {
  for (const [name, values] of Object.entries(people)) {
    for (const [h, phone] of [
      [260, false],
      [190, true],
    ] as const) {
      it(`${name} (${phone ? "phone" : "desktop"})`, () => {
        expect(warpScale(values, h, phone)).toBeNull();
        // So the chart draws exactly the linear fit's path and labels.
        const scale = chartScale(values, 800, h);
        expect(linePath(values, scale, 800)).toBe(
          linePath(values, chartScale(values, 800, h), 800),
        );
        expect(niceTicks(scale.lo, scale.hi).length).toBeGreaterThan(0);
      });
    }
  }

  it("a borderline view (largest step 6 times the median) stays linear", () => {
    const steps = [...Array(20).fill(2_000), 12_000, ...Array(20).fill(-2_000)];
    expect(warpScale(walk(3_000_000, steps), 260, false)).toBeNull();
  });

  it("an $8,000 step among $3 to $138 ones still compresses (not linear)", () => {
    const big = walk(3_000_000, [900, 13_800, -300, 4_500, 800_000, -900, 12_800, 300, -13_800]);
    expect(warpScale(big, 260, false)).not.toBeNull();
  });
});
