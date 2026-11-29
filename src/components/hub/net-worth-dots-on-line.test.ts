import { describe, expect, it } from "vitest";
import { DOT_GAP, DOT_GAP_NARROW, layoutDots } from "@/insights/net-worth-movements";
import type { NetWorthEvent } from "@/insights/net-worth-events";
import { warpScale } from "./net-worth-warp";

// Founder's walker: grouped dots floated off the squeezed line (61 px on a phone, 36 px on a
// computer). Every dot, grouped or single, sits ON the drawn line at its x: 0 to 1 px.

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
const sizes = [300, 900, 4_500, 12_800, 13_800];
function days(n: number, jumpAt: number) {
  let s = 17;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const out: { date: string; cents: number }[] = [];
  let c = 3_000_000;
  for (let i = 0; i < n; i++) {
    c +=
      i === jumpAt ? 800_000 : sizes[Math.floor(next() * sizes.length)] * (next() < 0.5 ? -1 : 1);
    out.push({ date: day(i), cents: c });
  }
  return out;
}
const event = (n: number, k: number): NetWorthEvent => ({
  date: day(n),
  kind: "purchase",
  label: `Bought: Shop ${n}-${k}`,
  cents: -(1_000 + k),
  href: "/transactions",
});

describe("dots sit on the drawn line on the squeezed scale", () => {
  for (const [name, width, height, gap, phone] of [
    ["phone, expanded 3M", 340, 300, DOT_GAP_NARROW, true],
    ["desktop, expanded ALL", 1100, 420, DOT_GAP, false],
  ] as const) {
    it(name, () => {
      const shown = days(name.includes("3M") ? 90 : 400, name.includes("3M") ? 40 : 150);
      const warp = warpScale(
        shown.map((d) => d.cents),
        height,
        phone,
      )!;
      expect(warp).not.toBeNull();
      const x = (i: number) => (i / (shown.length - 1)) * width;
      const events = shown.flatMap((_, n) => [0, 1, 2].map((k) => event(n, k)));
      const dots = layoutDots({ events, days: shown, x, y: warp.y, gap });
      expect(dots.some((d) => d.events.length > 1)).toBe(true);
      for (const d of dots) {
        // The line's height at x: straight between the two days either side of it.
        const u = (d.x / width) * (shown.length - 1);
        const i = Math.min(shown.length - 2, Math.floor(u));
        const line =
          warp.y(shown[i].cents) + (warp.y(shown[i + 1].cents) - warp.y(shown[i].cents)) * (u - i);
        expect(Math.abs(d.y - line)).toBeLessThanOrEqual(1);
      }
    });
  }
});
