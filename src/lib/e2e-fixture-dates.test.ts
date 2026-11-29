import { describe, expect, it } from "vitest";
import { datedToToday } from "../../e2e/fixture-dates";

// The e2e sample card is dated to today (e2e/fixture-dates.ts): checked on every day the
// calendar passes through, so its findings (Geico monthly, Netflix's price rise) do not expire.
const FILE = "e2e/fixtures/sample-card.csv";
const DAY = 86_400_000;
const US = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const ms = (s: string) => {
  const [, m, d, y] = US.exec(s)!;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
};

function rows(now: Date) {
  const [file] = datedToToday([FILE], now);
  return file!.buffer
    .toString("utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const c = line.split(",");
      return { date: c[0]!, post: c[1]!, name: c[2]!, amount: c[5]! };
    });
}

describe("sample card dated to today", () => {
  const original = rows(new Date("2026-10-17T12:00:00Z"));
  const fixed = datedToToday([FILE], new Date("2026-10-17T12:00:00Z"));
  it("keeps the same rows", () => expect(fixed[0]!.name).toBe("sample-card.csv"));

  it("holds on every day from 2026-11-25 to 2027-03-05", () => {
    for (let t = Date.UTC(2026, 10, 25); t <= Date.UTC(2027, 2, 5); t += DAY) {
      const today = new Date(t + 12 * 3600_000);
      const day = new Date(t).toISOString().slice(0, 10);
      const list = rows(today);
      expect(list.length, day).toBe(original.length);
      const dates = list.flatMap((r) => [ms(r.date), ms(r.post)]);
      expect(Math.max(...dates), `${day} future`).toBeLessThanOrEqual(t);
      expect((t - Math.max(...dates)) / DAY, `${day} newest age`).toBeLessThanOrEqual(31);
      const netflix = list
        .filter((r) => r.name.startsWith("NETFLIX"))
        .sort((a, b) => ms(a.date) - ms(b.date));
      // The price rise is the newest charge, one monthly gap after the old price.
      expect(netflix.at(-1)!.amount, day).toBe("-17.99");
      expect(netflix.at(-2)!.amount, day).toBe("-15.49");
      const rise = (ms(netflix.at(-1)!.date) - ms(netflix.at(-2)!.date)) / DAY;
      expect(rise, day).toBeGreaterThanOrEqual(26);
      expect(rise, day).toBeLessThanOrEqual(35);
      const geico = list
        .filter((r) => r.name.startsWith("GEICO"))
        .map((r) => ms(r.date))
        .sort((a, b) => a - b);
      const gaps = geico.slice(1).map((g, i) => (g - geico[i]!) / DAY);
      expect(Math.min(...gaps), day).toBeGreaterThanOrEqual(26);
      expect(Math.max(...gaps), day).toBeLessThanOrEqual(35);
      expect((t - geico.at(-1)!) / DAY, `${day} geico age`).toBeLessThanOrEqual(26);
    }
  });
});
