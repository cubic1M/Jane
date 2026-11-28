import { describe, expect, it } from "vitest";
import { fitScale, niceTicks, scaleAt, zeroGuide } from "./net-worth-geometry";
import { warpScale, warpTicks } from "./net-worth-warp";

// Founder's walker: "the $0 line drawn below the chart, across the range buttons". Every guide
// (the $0 line, the start-of-window line, the labels, the line's own days) uses the same map as
// the line and is inside the plot, or is not drawn: on the linear scale and the compressed one.

const walk = (start: number, steps: number[]) => {
  const out = [start];
  for (const s of steps) out.push(out[out.length - 1] + s);
  return out;
};
const steps = [900, 13_800, -300, 4_500, -900, 12_800, 300, -13_800];

const people: Record<string, number[]> = {
  // A student: near zero, below it and back, then one big deposit (the compressed scale).
  "crosses zero, big deposit": walk(20_000, [
    ...steps,
    ...steps.map((s) => -s * 2),
    800_000,
    ...steps,
  ]),
  "below zero for a stretch, big deposit": walk(-300_000, [...steps, 800_000, ...steps]),
  "never reaches zero, big deposit": walk(300_000, [...steps, 800_000, ...steps]),
  "all below zero, big drop": walk(-100_000, [...steps, -800_000, ...steps]),
  // The same without the big step (the linear scale).
  "crosses zero, quiet": walk(-30_000, [...steps, ...steps, ...steps, ...steps]),
  "never reaches zero, quiet": walk(300_000, [...steps, ...steps]),
};

describe("every guide is inside the plot or absent", () => {
  for (const [name, values] of Object.entries(people)) {
    for (const [h, phone] of [
      [260, false],
      [190, true],
    ] as const) {
      it(`${name} (${phone ? "phone" : "desktop"})`, () => {
        const warp = warpScale(values, h, phone);
        const fit = fitScale(values);
        const y = warp ? warp.y : scaleAt(fit, values.length, 300, h).y;
        const view = warp ?? fit;
        // The $0 guide: drawn only when the days cross zero, and then inside the plot.
        const zero = zeroGuide(view, y, h);
        if (Math.min(...values) < 0 && Math.max(...values) > 0) {
          expect(zero).not.toBeNull();
          expect(zero!).toBeGreaterThanOrEqual(0);
          expect(zero!).toBeLessThanOrEqual(h);
        } else if (warp) {
          expect(zero).toBeNull();
        }
        // The start line, the days themselves, and every label.
        const labels = warp ? warpTicks(warp, h) : niceTicks(fit.lo, fit.hi);
        for (const c of [values[0], ...values, ...labels]) {
          expect(y(c)).toBeGreaterThanOrEqual(0);
          expect(y(c)).toBeLessThanOrEqual(h);
        }
      });
    }
  }

  it("the compressed scale puts a value out of view far outside the plot: it is not drawn", () => {
    // Zero is below every day here; the map would put it far under the chart.
    const values = people["never reaches zero, big deposit"];
    const warp = warpScale(values, 260, false)!;
    expect(warp).not.toBeNull();
    expect(warp.y(0)).toBeGreaterThan(260);
    expect(zeroGuide(warp, warp.y, 260)).toBeNull();
  });
});
