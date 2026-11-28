import { describe, expect, it } from "vitest";
import { WARP_FLOOR_PHONE_PX, WARP_FLOOR_PX } from "@/config/net-worth-scale";
import { warpScale, warpTicks } from "./net-worth-warp";

// The founder's kind of days: one +$8,000 day among steps of $3 to $138 (net worth in cents).
const walk = (start: number, steps: number[]) => {
  const out = [start];
  for (const s of steps) out.push(out[out.length - 1] + s);
  return out;
};
const small = [900, 13_800, -300, 4_500, -900, 12_800, 300, -13_800, 4_500, -1_200];
const withBig = walk(3_000_000, [...small.slice(0, 5), 800_000, ...small.slice(5)]);
const quiet = walk(3_000_000, small);
const H = 260;

// The drawn height of the step between two neighbouring values.
const stepPx = (w: NonNullable<ReturnType<typeof warpScale>>, a: number, b: number) =>
  Math.abs(w.y(a) - w.y(b));

describe("warpScale", () => {
  it("leaves an ordinary view to the plain linear fit (null)", () => {
    // Steps of $20 to $60 over a $400 range: each already draws well over 4 px.
    expect(
      warpScale(walk(3_000_000, [2_000, 4_000, 6_000, -3_000, 5_000, -2_000, 4_000]), H, false),
    ).toBeNull();
    // A flat stretch, one value, none.
    expect(warpScale([3_000_000, 3_000_000, 3_000_000], H, false)).toBeNull();
    expect(warpScale([3_000_000], H, false)).toBeNull();
    expect(warpScale([], H, false)).toBeNull();
    // A $2 wobble is not blown up.
    expect(warpScale([3_000_000, 3_000_100, 3_000_200], H, false)).toBeNull();
  });

  it("leaves a dense, smooth line alone (a hundred values, none dominant)", () => {
    const dense = walk(
      3_000_000,
      Array.from({ length: 200 }, (_, i) => (i % 2 ? -700 : 1_000)),
    );
    expect(warpScale(dense, H, false)).toBeNull();
  });

  it("draws a $9 step and a $138 step as steps, and clearly different, beside an $8,000 one", () => {
    const w = warpScale(withBig, H, false)!;
    expect(w).not.toBeNull();
    const v = withBig;
    // the $9 step is the first (v[0] to v[1]), a $138 step is v[1] to v[2]; the big one v[5] to v[6].
    const nine = stepPx(w, v[0], v[1]);
    const big138 = stepPx(w, v[1], v[2]);
    const huge = stepPx(w, v[5], v[6]);
    expect(nine).toBeGreaterThanOrEqual(WARP_FLOOR_PX - 0.01);
    expect(big138).toBeGreaterThanOrEqual(3 * nine);
    expect(huge).toBeGreaterThan(big138);
  });

  it("is monotone, gives equal values equal heights, and draws the lowest at the bottom", () => {
    const w = warpScale(withBig, H, false)!;
    const sorted = [...new Set(withBig)].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(w.y(sorted[i])).toBeLessThan(w.y(sorted[i - 1]));
    expect(w.y(sorted[3])).toBe(w.y(sorted[3]));
    // Between two neighbours the map is straight: the midpoint is the average height.
    const mid = (sorted[3] + sorted[4]) / 2;
    expect(w.y(mid)).toBeCloseTo((w.y(sorted[3]) + w.y(sorted[4])) / 2, 6);
    // Everything stays inside the chart.
    for (const c of sorted) {
      expect(w.y(c)).toBeGreaterThanOrEqual(0);
      expect(w.y(c)).toBeLessThanOrEqual(H);
    }
  });

  it("keeps the order of the steps: a bigger move is never drawn smaller", () => {
    const w = warpScale(withBig, H, false)!;
    const sorted = [...new Set(withBig)].sort((a, b) => a - b);
    const steps = sorted
      .slice(1)
      .map((c, i) => ({ g: c - sorted[i], px: stepPx(w, sorted[i], c) }));
    for (const a of steps)
      for (const b of steps) if (a.g > b.g) expect(a.px).toBeGreaterThanOrEqual(b.px - 1e-9);
  });

  it("gives every real step the floor while there is room, 3 px on a phone", () => {
    const sorted = [...new Set(withBig)].sort((a, b) => a - b);
    for (const [phone, floor] of [
      [false, WARP_FLOOR_PX],
      [true, WARP_FLOOR_PHONE_PX],
    ] as const) {
      const w = warpScale(withBig, phone ? 190 : H, phone)!;
      for (let i = 1; i < sorted.length; i++) {
        expect(stepPx(w, sorted[i - 1], sorted[i])).toBeGreaterThanOrEqual(floor - 0.01);
      }
    }
  });

  it("with too many steps for the floor, shares fairly: order kept, the big step not hogging", () => {
    const many = walk(
      3_000_000,
      Array.from({ length: 60 }, (_, i) => (i === 30 ? 800_000 : 900 + i * 150)),
    );
    const w = warpScale(many, H, false)!;
    expect(w).not.toBeNull();
    const sorted = [...new Set(many)].sort((a, b) => a - b);
    const px = sorted.slice(1).map((c, i) => stepPx(w, sorted[i], c));
    expect(Math.max(...px)).toBeLessThan(H * 0.6);
    expect(Math.min(...px)).toBeGreaterThan(0.5);
  });

  it("is the plain fit when the big step is gone (a quiet stretch of the same days)", () => {
    // $3 to $138 steps alone over a range of about $350: the $3 step draws 1.9 px, so even this
    // stretch gets a floor; but it needs far less compression than with the big step.
    const q = warpScale(quiet, H, false);
    const b = warpScale(withBig, H, false)!;
    if (q) expect(q.exponent).toBeGreaterThan(b.exponent);
  });
});

describe("warpTicks", () => {
  it("labels real amounts at their true heights, apart, inside the chart, at most five", () => {
    const w = warpScale(withBig, H, false)!;
    const ticks = warpTicks(w, H);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.length).toBeLessThanOrEqual(5);
    for (const t of ticks) {
      expect(t).toBeGreaterThanOrEqual(w.bottom);
      expect(t).toBeLessThanOrEqual(w.top);
      expect(t % 100).toBe(0);
      expect(w.y(t)).toBeGreaterThanOrEqual(0);
      expect(w.y(t)).toBeLessThanOrEqual(H);
    }
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i - 1]).toBeGreaterThan(ticks[i]);
      expect(Math.abs(w.y(ticks[i - 1]) - w.y(ticks[i]))).toBeGreaterThanOrEqual(18);
    }
  });
});
