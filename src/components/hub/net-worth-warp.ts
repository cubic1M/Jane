// The net worth line's scale when one big step would flatten the small ones (./net-worth-chart.tsx),
// pure so it can be tested. A monotone map from dollars to height built from the values in view:
// each gap between two neighbouring values gets a share of the height that grows with the gap, but
// less than in proportion, and every real step gets a floor while there is room. Between two
// neighbouring values the map is a straight line, so the line stays a plain line: nothing is cut
// out and no break is drawn. It returns null, meaning "use the plain linear fit", unless the small
// steps would be too small to see.
import {
  REAL_STEP_CENTS,
  WARP_DOMINANCE_RATIO,
  WARP_EXPONENT_MIN,
  WARP_EXPONENT_STEP,
  WARP_FLOOR_PHONE_PX,
  WARP_FLOOR_PX,
  WARP_TICK_GAP_PX,
  WARP_TICKS_MAX,
  WARP_UNDER_FLOOR_SHARE,
} from "@/config/net-worth-scale";
import { MIN_SPAN_CENTS, PAD_SHARE, PAD_Y } from "./net-worth-geometry";

export type Warp = {
  // The pixel row of a net worth, in cents (straight lines between values in view, and past the
  // lowest and highest by the slope of the last step).
  y: (cents: number) => number;
  // The power used: 1 would be the linear fit.
  exponent: number;
  // The lowest and highest value in view.
  bottom: number;
  top: number;
};

// Shares of `room` pixels for the steps, summing to room: each a power of its size, a real step at
// least `floor`. The floor is met by raising the power's constant, so a bigger step is never
// smaller than a smaller one.
function shares(gaps: readonly number[], exponent: number, room: number, floor: number): number[] {
  const w = gaps.map((g) => Math.pow(g / 100, exponent));
  const total = w.reduce((a, b) => a + b, 0);
  const at = (k: number) =>
    gaps.map((g, i) => (g >= REAL_STEP_CENTS ? Math.max(floor, k * w[i]) : k * w[i]));
  const sum = (k: number) => at(k).reduce((a, b) => a + b, 0);
  let lo = 0;
  let hi = room / total;
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2;
    if (sum(mid) < room) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2);
}

// The map for these values (net worth in cents, one per day in view) on a chart `height` pixels
// tall; null when the plain linear fit shows every real step well enough.
export function warpScale(values: readonly number[], height: number, phone: boolean): Warp | null {
  const v = [...new Set(values)].sort((a, b) => a - b);
  if (v.length < 2) return null;
  const span = v[v.length - 1] - v[0];
  if (span < MIN_SPAN_CENTS) return null;
  // The room the values themselves take: the chart less its padding, as fitScale lays it out.
  const room = (height - PAD_Y * 2) / (1 + PAD_SHARE * 2);
  const gaps = v.slice(1).map((x, i) => x - v[i]);
  const real = gaps.filter((g) => g >= REAL_STEP_CENTS);
  if (real.length === 0) return null;
  const floor = phone ? WARP_FLOOR_PHONE_PX : WARP_FLOOR_PX;
  // The floor each real step can be given: all of it, or what fits (half the room shared).
  const f = Math.min(floor, room / (2 * real.length));
  const linearPx = (g: number) => (g * room) / span;
  // Compress only when one step dominates (WARP_DOMINANCE_RATIO, WARP_UNDER_FLOOR_SHARE in
  // config). Steps here are the days' own moves, in order: the largest is many times the typical
  // (median) real move, and on the plain fit a good share of the real moves would draw under the
  // floor. Otherwise the plain linear fit: when in doubt, linear.
  const moves = values
    .slice(1)
    .map((c, i) => Math.abs(c - values[i]))
    .filter((m) => m >= REAL_STEP_CENTS)
    .sort((p, q) => p - q);
  if (moves.length === 0) return null;
  const median = moves[Math.floor(moves.length / 2)];
  if (moves[moves.length - 1] < WARP_DOMINANCE_RATIO * median) return null;
  const under = moves.filter((m) => linearPx(m) < floor).length;
  if (under < moves.length * WARP_UNDER_FLOOR_SHARE) return null;
  // As little compression as reaches the floor, down to the least power.
  let exponent = WARP_EXPONENT_MIN;
  for (let e = 1 - WARP_EXPONENT_STEP; e > WARP_EXPONENT_MIN + 1e-9; e -= WARP_EXPONENT_STEP) {
    const w = gaps.map((g) => Math.pow(g / 100, e));
    const total = w.reduce((a, b) => a + b, 0);
    if ((Math.min(...real.map((g) => Math.pow(g / 100, e))) / total) * room >= f) {
      exponent = Math.round(e * 100) / 100;
      break;
    }
  }
  const px = shares(gaps, exponent, room, f);
  // Rows from the bottom value up: knots[k] is the height, in pixels above the bottom value.
  const up: number[] = [0];
  for (const s of px) up.push(up[up.length - 1] + s);
  const base = height - PAD_Y - room * PAD_SHARE;
  const bottom = v[0];
  const top = v[v.length - 1];
  const y = (cents: number): number => {
    let k: number;
    if (cents <= bottom) k = 0;
    else if (cents >= top) k = v.length - 2;
    else {
      let a = 0;
      let b = v.length - 1;
      while (b - a > 1) {
        const m = (a + b) >> 1;
        if (v[m] <= cents) a = m;
        else b = m;
      }
      k = a;
    }
    const along = up[k] + ((cents - v[k]) / gaps[k]) * px[k];
    return base - along;
  };
  return { y, exponent, bottom, top };
}

// Axis labels for the warped scale: round amounts (1, 2 or 5 times a power of ten, the rounder the
// better), each at least WARP_TICK_GAP_PX from the others, up to WARP_TICKS_MAX; real amounts at
// their true heights, so they are not evenly spaced in dollars.
export function warpTicks(warp: Warp, height: number): number[] {
  const span = warp.top - warp.bottom;
  const chosen: number[] = [];
  const clear = (c: number) =>
    chosen.every((t) => Math.abs(warp.y(t) - warp.y(c)) >= WARP_TICK_GAP_PX);
  const inside = (c: number) => warp.y(c) >= PAD_Y - 4 && warp.y(c) <= height - PAD_Y + 4;
  const steps: number[] = [];
  for (let p = 1e12; p >= 100; p /= 10) for (const m of [5, 2, 1]) steps.push(m * p);
  for (const step of steps) {
    if (step > span * 2) continue;
    if (span / step > 400) break;
    for (let c = Math.ceil(warp.bottom / step) * step; c <= warp.top; c += step) {
      if (chosen.length >= WARP_TICKS_MAX) break;
      if (inside(c) && clear(c)) chosen.push(c);
    }
  }
  return chosen.sort((a, b) => b - a);
}
