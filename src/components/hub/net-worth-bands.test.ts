import { describe, expect, it } from "vitest";
import { warpScale } from "./net-worth-warp";

// Founder's walker: with two big moves of similar size in view nothing was shortened and the small
// days went flat. A gap between neighbouring values is big when it is at least 25 times the
// median real move; both jumps are then shortened, everything else at one rate.

const sizes = [300, 900, 4_500, 12_800, 13_800];
// Days of $3 to $138 around a level, then jumps between levels: `plan` is [days, jump after].
function plan(seed: number, parts: [number, number | null][]): number[] {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const out: number[] = [3_000_000];
  for (const [days, jump] of parts) {
    for (let i = 0; i < days; i++) {
      out.push(
        out[out.length - 1] + sizes[Math.floor(next() * sizes.length)] * (next() < 0.5 ? -1 : 1),
      );
    }
    if (jump !== null) out.push(out[out.length - 1] + jump);
  }
  return out;
}

const H = 260;
type W = NonNullable<ReturnType<typeof warpScale>>;
function steps(values: number[], w: W) {
  const out: { cents: number; px: number; jump: boolean }[] = [];
  for (let i = 1; i < values.length; i++) {
    const [a, b] = [values[i - 1], values[i]];
    if (a === b) continue;
    const jump = w.gaps.some((g) => Math.min(a, b) <= g.lo && Math.max(a, b) >= g.hi);
    out.push({ cents: Math.abs(b - a), px: Math.abs(w.y(a) - w.y(b)), jump });
  }
  return out;
}

describe("two or three big moves in view", () => {
  const two = plan(21, [
    [30, 800_000],
    [30, -2_000_000],
    [30, null],
  ]);

  it("shortens both gaps; steps keep their dollar ratio everywhere; the jumps are the tallest", () => {
    const w = warpScale(two, H, false)!;
    expect(w).not.toBeNull();
    expect(w.gaps.length).toBe(2);
    const st = steps(two, w);
    const ord = st.filter((s) => !s.jump);
    const rate = ord[0].px / ord[0].cents;
    for (const s of ord) expect(s.px / s.cents).toBeCloseTo(rate, 9);
    // So a $138 step is 15.33 times a $9 one, a $45 step 5 times, in any month.
    const jumps = st.filter((s) => s.jump).map((s) => s.px);
    expect(jumps.length).toBe(2);
    expect(Math.min(...jumps)).toBeGreaterThan(Math.max(...ord.map((s) => s.px)));
    for (const s of st.filter((x) => x.jump)) expect(s.px).toBeLessThan(s.cents * rate);
  });

  it("three big moves: all three shortened", () => {
    const three = plan(5, [
      [25, 800_000],
      [25, -2_000_000],
      [25, 4_000_000],
      [25, null],
    ]);
    const w = warpScale(three, H, false)!;
    expect(w.gaps.length).toBe(3);
    const st = steps(three, w);
    const ord = st.filter((s) => !s.jump);
    for (const j of st.filter((s) => s.jump))
      expect(j.px).toBeGreaterThan(Math.max(...ord.map((s) => s.px)));
  });

  it("two big moves that return INTO the first band: one gap", () => {
    const back = plan(8, [
      [30, 800_000],
      [30, -800_000],
      [30, null],
    ]);
    const w = warpScale(back, H, false)!;
    expect(w).not.toBeNull();
    expect(w.gaps.length).toBe(1);
  });

  it("monotone and finite", () => {
    const w = warpScale(two, H, false)!;
    const sorted = [...new Set(two)].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      expect(Number.isFinite(w.y(sorted[i]))).toBe(true);
      expect(w.y(sorted[i])).toBeLessThan(w.y(sorted[i - 1]));
    }
  });
});

describe("views with nothing big stay linear", () => {
  it("a quiet view", () => {
    expect(warpScale(plan(2, [[40, null]]), H, false)).toBeNull();
  });
  it("a steady drift of $50 a day with one $600 day ($600 is under 25 times the median)", () => {
    const drift = Array.from(
      { length: 60 },
      (_, i) => 3_000_000 + i * 5_000 + (i >= 30 ? 60_000 : 0),
    );
    expect(warpScale(drift, H, false)).toBeNull();
  });
});

describe("a shortened gap is never drawn longer than its dollars", () => {
  it("a $300 gap among a wide ordinary span is not enlarged", () => {
    // Days of $3 to $138 spread over about $10,000 of ordinary span with one $300 gap in it.
    const values = [
      ...Array.from({ length: 40 }, (_, i) => 3_000_000 + i * 25_000),
      4_030_000,
      ...Array.from({ length: 10 }, (_, i) => 4_030_000 + 1_000 + i * 900),
    ];
    const w = warpScale(values, 260, false);
    if (w) {
      const rate = Math.abs(w.y(3_000_000) - w.y(3_025_000)) / 25_000;
      for (const g of w.gaps) {
        expect(Math.abs(w.y(g.lo) - w.y(g.hi))).toBeLessThanOrEqual((g.hi - g.lo) * rate + 1e-6);
      }
    }
  });
});
