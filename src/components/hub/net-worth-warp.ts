// The net worth line's scale when one big jump would flatten the small steps (./net-worth-chart.tsx),
// pure so it can be tested. One dollars-per-pixel rate for the whole chart; the only exception is a
// big EMPTY gap between the values in view (the dollars a jump crosses, where no day sits), drawn
// shorter than its dollars. Nothing else is stretched or squeezed and there are no floors, so
// anywhere on the chart a $138 step is 15 times a $9 step. Straight between any two values, so the
// line stays a plain line. It returns null, meaning "use the plain linear fit", unless one day's
// move dominates and a big gap exists.
import {
  REAL_STEP_CENTS,
  WARP_BIG_GAPS_MAX,
  WARP_BIG_GAP_TIMES,
  WARP_DOMINANCE_RATIO,
  WARP_FLOOR_PHONE_PX,
  WARP_FLOOR_PX,
  WARP_GAP_SHARE,
  WARP_GAP_SHARE_MANY,
  WARP_GAP_SHARE_MAX,
  WARP_GAP_SHARE_STEP,
  WARP_TICK_GAP_PX,
  WARP_TICKS_MAX,
  WARP_UNDER_FLOOR_SHARE,
} from "@/config/net-worth-scale";
import { MIN_SPAN_CENTS, PAD_SHARE, PAD_Y } from "./net-worth-geometry";

export type Warp = {
  // The pixel row of a net worth, in cents (straight lines between the breakpoints, and past the
  // lowest and highest at the ordinary rate).
  y: (cents: number) => number;
  // The lowest and highest value in view.
  bottom: number;
  top: number;
  // The shortened gaps (empty stretches of dollars), lowest first.
  gaps: { lo: number; hi: number }[];
};

// The map for these values (net worth in cents, one per day in view, in order) on a chart `height`
// pixels tall; null when the plain linear fit is right.
export function warpScale(values: readonly number[], height: number, phone: boolean): Warp | null {
  const v = [...new Set(values)].sort((a, b) => a - b);
  if (v.length < 2) return null;
  const span = v[v.length - 1] - v[0];
  if (span < MIN_SPAN_CENTS) return null;
  // The room the values themselves take: the chart less its padding, as fitScale lays it out.
  const room = (height - PAD_Y * 2) / (1 + PAD_SHARE * 2);
  const floor = phone ? WARP_FLOOR_PHONE_PX : WARP_FLOOR_PX;
  const linearPx = (g: number) => (g * room) / span;
  // The trigger: one day's move dominates, and a third of the real moves would be under the floor.
  const moves = values
    .slice(1)
    .map((c, i) => Math.abs(c - values[i]))
    .filter((m) => m >= REAL_STEP_CENTS)
    .sort((p, q) => p - q);
  if (moves.length === 0) return null;
  const median = moves[Math.floor(moves.length / 2)];
  if (moves[moves.length - 1] < WARP_DOMINANCE_RATIO * median) return null;
  if (moves.filter((m) => linearPx(m) < floor).length < moves.length * WARP_UNDER_FLOOR_SHARE) {
    return null;
  }
  // The big gaps: a gap between neighbouring sorted values that is at least WARP_BIG_GAP_TIMES the
  // median real move; the largest three at most. If the height cannot be shared so that each is
  // drawn taller than the tallest ordinary step, fewer are shortened (the smallest dropped first)
  // before the plain fit.
  const candidates = v
    .slice(1)
    .map((hi, i) => ({ lo: v[i], hi, g: hi - v[i] }))
    .filter((gap) => gap.g >= WARP_BIG_GAP_TIMES * median)
    .sort((p, q) => q.g - p.g)
    .slice(0, WARP_BIG_GAPS_MAX);
  for (let k = candidates.length; k >= 1; k--) {
    const warp = build(values, v, candidates.slice(0, k), height, room);
    if (warp) return warp;
  }
  return null;
}

// The map with these gaps shortened, or null when it cannot hold (no ordinary stretch, or a
// shortened gap that cannot be drawn taller than the tallest ordinary step).
function build(
  values: readonly number[],
  v: readonly number[],
  gaps: { lo: number; hi: number; g: number }[],
  height: number,
  room: number,
): Warp | null {
  const big = [...gaps].sort((p, q) => p.lo - q.lo);
  const span = v[v.length - 1] - v[0];
  const bigTotal = big.reduce((a, b) => a + b.g, 0);
  const ordinary = span - bigTotal;
  // Nothing but big gaps (no ordinary stretch to give the rest of the height): not this one.
  if (ordinary <= 0) return null;
  // The tallest ordinary move (one that crosses no big gap).
  const crosses = (a: number, b: number) =>
    big.some((g) => Math.min(a, b) <= g.lo && Math.max(a, b) >= g.hi);
  let tallest = 0;
  for (let i = 1; i < values.length; i++) {
    if (!crosses(values[i - 1], values[i]))
      tallest = Math.max(tallest, Math.abs(values[i] - values[i - 1]));
  }
  // The share of the height the big gaps get: more until each is drawn taller than the tallest
  // ordinary step, up to the most.
  let share = big.length === 1 ? WARP_GAP_SHARE : WARP_GAP_SHARE_MANY;
  const smallest = Math.min(...big.map((g) => g.g));
  const holds = (sh: number) =>
    (sh * room * smallest) / bigTotal > tallest * (((1 - sh) * room) / ordinary);
  for (; share < WARP_GAP_SHARE_MAX - 1e-9 && !holds(share); share += WARP_GAP_SHARE_STEP);
  // Even at the most share a shortened gap is not drawn taller than the tallest ordinary step.
  if (!holds(share)) return null;
  const rate = ((1 - share) * room) / ordinary; // px per cent in ordinary stretches
  const gapRate = (share * room) / bigTotal; // px per cent in a shortened gap (the same for all)
  // A shortened gap is drawn shorter than its dollars, never longer: otherwise not these gaps.
  if (gapRate > rate) return null;
  // Breakpoints from the bottom up: [value, pixels above the bottom].
  const knots: [number, number][] = [[v[0], 0]];
  for (const g of big) {
    const last = knots[knots.length - 1];
    knots.push([g.lo, last[1] + (g.lo - last[0]) * rate]);
    knots.push([g.hi, knots[knots.length - 1][1] + g.g * gapRate]);
  }
  const lastKnot = knots[knots.length - 1];
  const top = v[v.length - 1];
  knots.push([top, lastKnot[1] + (top - lastKnot[0]) * rate]);
  const base = height - PAD_Y - room * PAD_SHARE;
  const y = (cents: number): number => {
    if (cents <= knots[0][0]) return base + (knots[0][0] - cents) * rate;
    const end = knots[knots.length - 1];
    if (cents >= end[0]) return base - end[1] - (cents - end[0]) * rate;
    let k = 0;
    while (k < knots.length - 2 && cents >= knots[k + 1][0]) k++;
    const [c0, p0] = knots[k];
    const [c1, p1] = knots[k + 1];
    return base - (c1 === c0 ? p0 : p0 + ((cents - c0) / (c1 - c0)) * (p1 - p0));
  };
  return { y, bottom: v[0], top, gaps: big.map((g) => ({ lo: g.lo, hi: g.hi })) };
}

// Axis labels for the scale: round amounts (1, 2 or 5 times a power of ten, the rounder the
// better) in the ordinary stretches, none inside a shortened gap, each at least WARP_TICK_GAP_PX
// from the others, up to WARP_TICKS_MAX; then every stretch that holds days and has no label gets
// its high or low when there is room. Real amounts at their true heights.
export function warpTicks(warp: Warp, height: number): number[] {
  const span = warp.top - warp.bottom;
  const chosen: number[] = [];
  const inGap = (c: number) => warp.gaps.some((g) => c > g.lo && c < g.hi);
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
      if (!inGap(c) && inside(c) && clear(c)) chosen.push(c);
    }
  }
  // The stretches that hold days.
  const edges = [warp.bottom, ...warp.gaps.flatMap((g) => [g.lo, g.hi]), warp.top];
  for (let i = 0; i < edges.length; i += 2) {
    const [lo, hi] = [edges[i], edges[i + 1]];
    if (chosen.some((t) => t >= lo && t <= hi)) continue;
    for (const c of [Math.floor(hi / 100) * 100, Math.ceil(lo / 100) * 100]) {
      if (c >= lo && c <= hi && inside(c) && clear(c)) {
        chosen.push(c);
        break;
      }
    }
  }
  return chosen.sort((a, b) => b - a);
}
