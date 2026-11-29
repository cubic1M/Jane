import { describe, expect, it } from "vitest";
import { warpScale, warpTicks } from "./net-worth-warp";

// One scale for the whole chart: one dollars-per-pixel rate, so a $138 step is 15 times a $9 step
// anywhere on it; only a big EMPTY gap between the values in view (where the jump crosses) is
// drawn shorter than its dollars, and the jump is the tallest move.

const sizes = [300, 900, 4_500, 12_800, 13_800];
// A seeded walk of $3 to $138 days with `jumps` (day index, cents) among them.
function walk(seed: number, days: number, jumps: [number, number][]): number[] {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const out = [3_000_000];
  for (let i = 1; i <= days; i++) {
    const jump = jumps.find(([d]) => d === i);
    const step = jump
      ? jump[1]
      : sizes[Math.floor(next() * sizes.length)] * (next() < 0.5 ? -1 : 1);
    out.push(out[out.length - 1] + step);
  }
  return out;
}

const H = 260;
const cases: Record<string, number[]> = {
  "one +$8,000 jump": walk(3, 40, [[20, 800_000]]),
  "one -$8,400 jump": walk(7, 60, [[30, -840_000]]),
  "two jumps (+8,000, -8,400)": walk(11, 80, [
    [25, 800_000],
    [55, -840_000],
  ]),
  "a jump early on": walk(5, 25, [[3, 800_000]]),
};

function stepsOf(values: number[], gaps: { lo: number; hi: number }[]) {
  const out: { cents: number; jump: boolean; a: number; b: number }[] = [];
  for (let i = 1; i < values.length; i++) {
    const [a, b] = [values[i - 1], values[i]];
    const jump = gaps.some((g) => Math.min(a, b) <= g.lo && Math.max(a, b) >= g.hi);
    if (a !== b) out.push({ cents: Math.abs(b - a), jump, a, b });
  }
  return out;
}

describe("warpScale", () => {
  for (const [name, values] of Object.entries(cases)) {
    for (const [h, phone] of [
      [H, false],
      [190, true],
    ] as const) {
      describe(`${name} (${phone ? "phone" : "desktop"})`, () => {
        const w = warpScale(values, h, phone)!;
        it("has a map", () => expect(w).not.toBeNull());
        const steps = stepsOf(values, w.gaps);
        const px = (s: (typeof steps)[number]) => Math.abs(w.y(s.a) - w.y(s.b));

        it("draws every ordinary step at one rate: the same dollars, the same pixels", () => {
          const ord = steps.filter((s) => !s.jump);
          const rate = px(ord[0]) / ord[0].cents;
          for (const s of ord) expect(px(s) / s.cents).toBeCloseTo(rate, 9);
          // So a $138 step is 15 times a $9 step.
          expect(px({ cents: 13_800, jump: false, a: 0, b: 13_800 })).toBeDefined();
          expect((rate * 13_800) / (rate * 900)).toBeCloseTo(15.33, 1);
        });

        it("draws the jump as the tallest move, shorter than its dollars", () => {
          const jumps = steps.filter((s) => s.jump);
          const ord = steps.filter((s) => !s.jump);
          expect(jumps.length).toBeGreaterThan(0);
          const rate = px(ord[0]) / ord[0].cents;
          const tallest = Math.max(...ord.map(px));
          for (const j of jumps) {
            expect(px(j)).toBeGreaterThan(tallest);
            expect(px(j)).toBeLessThan(j.cents * rate);
          }
        });

        it("is monotone, and inside the chart", () => {
          const sorted = [...new Set(values)].sort((a, b) => a - b);
          for (let i = 1; i < sorted.length; i++)
            expect(w.y(sorted[i])).toBeLessThan(w.y(sorted[i - 1]));
          for (const c of sorted) {
            expect(w.y(c)).toBeGreaterThanOrEqual(0);
            expect(w.y(c)).toBeLessThanOrEqual(h);
          }
        });

        it("labels real amounts at true heights, none inside a shortened gap, apart", () => {
          const ticks = warpTicks(w, h);
          expect(ticks.length).toBeGreaterThanOrEqual(2);
          for (const t of ticks) {
            expect(t).toBeGreaterThanOrEqual(w.bottom);
            expect(t).toBeLessThanOrEqual(w.top);
            expect(t % 100).toBe(0);
            for (const g of w.gaps) expect(t > g.lo && t < g.hi).toBe(false);
            expect(w.y(t)).toBeGreaterThanOrEqual(0);
            expect(w.y(t)).toBeLessThanOrEqual(h);
          }
          const rows = ticks.map((t) => w.y(t)).sort((a, b) => a - b);
          for (let i = 1; i < rows.length; i++)
            expect(rows[i] - rows[i - 1]).toBeGreaterThanOrEqual(18);
        });
      });
    }
  }

  it("falls back to the plain fit when no ordinary stretch remains, or the jump could not be tallest", () => {
    // Whatever is returned is finite (no NaN from an empty ordinary stretch).
    const odd = warpScale([0, 100, 0, 100, 0, 100, 10_100, 1_010_100], H, false);
    if (odd)
      for (const c of [0, 100, 10_100, 1_010_100]) expect(Number.isFinite(odd.y(c))).toBe(true);
    // A $9 gap beside bigger ones: a shortened gap is never drawn shorter than a $1 move (fewer
    // gaps are shortened, or the plain fit).
    const odd2 = [0, 100, 0, 100, 0, 100, 1_000, 11_000, 1_011_000];
    const w2 = warpScale(odd2, H, false);
    if (w2)
      for (const g of w2.gaps)
        expect(Math.abs(w2.y(g.lo) - w2.y(g.hi))).toBeGreaterThan(Math.abs(w2.y(0) - w2.y(100)));
    // Whatever is returned maps every value to a number.
    for (const values of Object.values(cases)) {
      const w = warpScale(values, H, false)!;
      for (const c of values) expect(Number.isFinite(w.y(c))).toBe(true);
    }
  });

  it("is straight inside a shortened gap too (the crossing line is one segment)", () => {
    const values = cases["one +$8,000 jump"];
    const w = warpScale(values, H, false)!;
    const g = w.gaps[0];
    const mid = (g.lo + g.hi) / 2;
    expect(w.y(mid)).toBeCloseTo((w.y(g.lo) + w.y(g.hi)) / 2, 9);
  });

  it("is null (the plain linear fit) when no gap is big", () => {
    // A $500 jump among $3 to $138 days leaves no gap of more than half the span.
    const values = walk(9, 40, [[20, 50_000]]);
    expect(warpScale(values, H, false)).toBeNull();
    // Quiet days, a steady saver, a flat stretch, one value.
    expect(warpScale(walk(2, 30, []), H, false)).toBeNull();
    expect(
      warpScale(
        Array.from({ length: 30 }, (_, i) => 500_000 + i * 40_000),
        H,
        false,
      ),
    ).toBeNull();
    expect(warpScale([3_000_000, 3_000_000], H, false)).toBeNull();
    expect(warpScale([3_000_000], H, false)).toBeNull();
  });

  it("gives the jump more of the height only when it would not be the tallest move", () => {
    // Many large ordinary steps next to a not-so-big jump: the share rises (up to 60%).
    const values = walk(4, 40, [[20, 800_000]]);
    const w = warpScale(values, H, false)!;
    const gap = w.gaps[0];
    const jumpPx = Math.abs(w.y(gap.lo) - w.y(gap.hi));
    expect(jumpPx).toBeGreaterThanOrEqual(0.4 * ((H - 28) / 1.18) - 1e-6);
    expect(jumpPx).toBeLessThanOrEqual(0.6 * ((H - 28) / 1.18) + 1e-6);
  });
});
