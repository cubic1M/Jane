import { describe, expect, it, vi } from "vitest";
import { addDays, billsNextMonth, comingUpBills, monthAheadEnd } from "@/detection/forecast";
import { detectionInputOf, billsAheadFor } from "@/detectors/recurring-source";
import { DETECTORS } from "@/detectors";
import { addMonths } from "@/lib/dates";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { account, built } from "@/traps/__fixtures__/built";

// Matching fix 5 (walker 12-02 on 3869a69). The month of bills is today through the same day next month, both
// included, and each bill counts once for the month: a rent already paid today counts on the 1st of next month; a
// rent due today and unpaid counts today and not again on the 1st; a bill on the 31st is one bill whether it
// falls on the 31st or the short month's last day; a weekly bill counts as many times as it falls.

const RENT = "RENT_AND_UTILITIES_RENT";
const PHONE = "RENT_AND_UTILITIES_TELEPHONE";
const INS = "GENERAL_SERVICES_INSURANCE";
const SERVICES = "GENERAL_SERVICES_OTHER_GENERAL_SERVICES";

type Row = {
  date: string;
  amountCents: number;
  description: string;
  pfc: string;
  accountId: string;
};
const row = (date: string, amountCents: number, description: string, pfc: string): Row => ({
  date,
  amountCents,
  description,
  pfc,
  accountId: "chk",
});
const firstOf = (day: string) => `${day.slice(0, 7)}-01`;
const lastOf = (month: string) => addDays(addMonths(`${month}-01`, 1), -1);

// A monthly charge on `day` of each of the 8 months before today's, and this month's when it is already past
// (or is today and `paid`). The 31st is the last day of a shorter month.
function monthlyOn(
  today: string,
  day: number,
  cents: number,
  name: string,
  pfc: string,
  paid = false,
) {
  const out: Row[] = [];
  for (let back = 0; back <= 8; back++) {
    const month = addMonths(firstOf(today), -back).slice(0, 7);
    const date = `${month}-${String(Math.min(day, Number(lastOf(month).slice(8, 10)))).padStart(2, "0")}`;
    if (date < today || (date === today && paid)) out.push(row(date, cents, name, pfc));
  }
  return out;
}
// A weekly charge on Wednesdays (2026-01-07 is one), every Wednesday before today.
function weekly(today: string, cents: number, name: string, pfc: string, weekday = 3) {
  const out: Row[] = [];
  for (let k = 1; k <= 40; k++) {
    const d = addDays(today, -k);
    if (new Date(`${d}T00:00:00Z`).getUTCDay() === weekday) out.push(row(d, cents, name, pfc));
  }
  return out;
}
const personOf = (today: string, rows: Row[]): ProfileInput =>
  built("sweep", "one bill", () => ({
    accounts: [account("chk", "checking", 500_000)],
    today,
    transactions: rows.sort((a, b) => a.date.localeCompare(b.date)),
  })).data();

const PEOPLE: readonly {
  name: string;
  rows: (today: string) => Row[];
  merchant: RegExp;
  // How many times the bill is in the month, worked from the calendar and not from the code.
  expected: (today: string) => number;
}[] = [
  {
    name: "rent on the 1st, paid on the day",
    rows: (t) => monthlyOn(t, 1, 160_000, "AVALON RENT", RENT, true),
    merchant: /AVALON/i,
    expected: () => 1,
  },
  {
    name: "rent on the 1st, unpaid on the day",
    rows: (t) => monthlyOn(t, 1, 160_000, "AVALON RENT", RENT, false),
    merchant: /AVALON/i,
    expected: () => 1,
  },
  {
    name: "a bill on the 15th",
    rows: (t) => monthlyOn(t, 15, 7_549, "VERIZON WIRELESS", PHONE),
    merchant: /VERIZON/i,
    expected: () => 1,
  },
  {
    name: "a bill on the 31st",
    rows: (t) => monthlyOn(t, 31, 9_000, "STATE FARM", INS),
    merchant: /STATE FARM/i,
    expected: () => 1,
  },
  ...[28, 29, 30].map((day) => ({
    name: `a bill on the ${day}th`,
    rows: (t: string) => monthlyOn(t, day, 9_000 + day, "STATE FARM", INS),
    merchant: /STATE FARM/i,
    expected: () => 1,
  })),
  // A weekly bill on each weekday (it falls on today and on the same day next month for some, on Jan 31 2027 and
  // Feb 1 2027 among them): the weekdays from today through the same day next month, both included; one on both
  // ends counts once.
  ...[0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    name: `a weekly bill (weekday ${weekday})`,
    rows: (t: string) => weekly(t, 6_000, "WEEKLY CLEANER SERVICE", SERVICES, weekday),
    merchant: /CLEANER/i,
    expected: (t: string) => {
      const end = addMonths(t, 1);
      const dates: string[] = [];
      for (let d = t; d <= end; d = addDays(d, 1))
        if (new Date(`${d}T00:00:00Z`).getUTCDay() === weekday) dates.push(d);
      return dates.length - (dates.includes(t) && dates.includes(end) ? 1 : 0);
    },
  })),
];

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
// Nov 25 to Mar 5, in a non-leap and a leap year.
const SWEEP = [...days("2026-11-25", 101), ...days("2027-11-25", 102)];
const CLOCKS = ["2026-12-31T23:00:00Z", "2027-01-01T03:00:00Z"];

describe("the month of bills, one month of each bill on every day from Nov 25 to Mar 5", () => {
  const tables: Record<string, string[]> = {};
  for (const clock of CLOCKS) {
    it(`at ${clock}`, () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(clock));
      const lines: string[] = [];
      for (const p of PEOPLE) {
        let wrong = 0;
        let min = Infinity;
        let max = 0;
        for (const today of SWEEP) {
          const data = personOf(today, p.rows(today));
          const rows = billsNextMonth(detectionInputOf(data)).filter((b) =>
            p.merchant.test(b.merchant),
          );
          const want = p.expected(today);
          min = Math.min(min, rows.length);
          max = Math.max(max, rows.length);
          if (rows.length !== want) wrong++;
          // Exactly the month's count, whether a bill was lost or counted twice (the dates tell which).
          expect(
            rows,
            `${p.name} on ${today}: wanted ${want}, got ${rows.map((r) => r.date)}`,
          ).toHaveLength(want);
          // The card's figure is this function's sum.
          expect(billsAheadFor(data).cents, `${p.name} ${today}`).toBe(
            billsNextMonth(detectionInputOf(data)).reduce((n, b) => n + b.amountCents, 0),
          );
        }
        lines.push(
          `${p.name}: ${SWEEP.length} days, ${SWEEP.length - wrong} right, ${min} to ${max} a month`,
        );
      }
      vi.useRealTimers();
      tables[clock] = lines;
      process.stderr.write(`SWEEP ${clock}\n${lines.join("\n")}\n`);
    });
  }
  it("3 pm and 7 pm agree", () => {
    expect(tables[CLOCKS[0]!]).toEqual(tables[CLOCKS[1]!]);
  });
});

describe("bills dated the 28th, 29th, 30th and 31st together, every day", () => {
  it("each is one bill in the month, so the figure is one month of each (walker: $1,740.49 on Feb 28 2027)", () => {
    const names = ["ONE WATER", "TWO POWER", "THREE GAS", "FOUR INSURANCE"];
    const cents = [4_000, 5_000, 6_000, 9_900];
    for (const today of SWEEP) {
      const rows = [28, 29, 30, 31].flatMap((day, i) =>
        monthlyOn(today, day, cents[i]!, names[i]!, SERVICES),
      );
      const month = billsNextMonth(detectionInputOf(personOf(today, rows)));
      expect(
        month.reduce((n, b) => n + b.amountCents, 0),
        today,
      ).toBe(cents.reduce((a, b) => a + b, 0));
    }
  });
});

describe("the window and its stand-ins", () => {
  it("ends on the same day next month, or the last day of a shorter one, included", () => {
    const ends: Record<string, string> = {
      "2026-12-01": "2027-01-01",
      "2027-01-29": "2027-02-28",
      "2027-01-30": "2027-02-28",
      "2027-01-31": "2027-02-28",
      "2028-01-29": "2028-02-29",
      "2028-01-31": "2028-02-29",
      "2027-03-31": "2027-04-30",
      "2026-12-31": "2027-01-31",
    };
    for (const [day, end] of Object.entries(ends)) expect(monthAheadEnd(day), day).toBe(end);
  });

  it("Dec 1, rent paid today: the Jan 1 rent counts, $2,060.49 by hand", () => {
    // Rent $1,600.00 paid today, phone $75.49 on the 12th, internet $65.00 on the 20th, insurance $180.00 on the
    // 28th, and $140.00 a month more of a utility on the 5th: 1,600.00 + 75.49 + 65.00 + 180.00 + 140.00 = $2,060.49.
    const today = "2026-12-01";
    const rows = [
      ...monthlyOn(today, 1, 160_000, "AVALON RENT", RENT, true),
      ...monthlyOn(today, 12, 7_549, "VERIZON WIRELESS", PHONE),
      ...monthlyOn(today, 20, 6_500, "COMCAST INTERNET", "RENT_AND_UTILITIES_INTERNET_AND_CABLE"),
      ...monthlyOn(today, 28, 18_000, "STATE FARM", INS),
      ...monthlyOn(today, 5, 14_000, "PGE", "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY"),
    ];
    const data = personOf(today, rows);
    const month = billsNextMonth(detectionInputOf(data));
    expect(month.map((b) => `${b.date} ${b.amountCents}`)).toEqual([
      "2026-12-05 14000",
      "2026-12-12 7549",
      "2026-12-20 6500",
      "2026-12-28 18000",
      "2027-01-01 160000",
    ]);
    expect(month.reduce((n, b) => n + b.amountCents, 0)).toBe(206_049);
    // Unpaid today: the Dec 1 rent counts, the Jan 1 one is the next month's.
    const unpaid = personOf(today, [...rows.filter((r) => r.date !== today)]);
    const m2 = billsNextMonth(detectionInputOf(unpaid));
    expect(m2.filter((b) => /AVALON/i.test(b.merchant)).map((b) => b.date)).toEqual(["2026-12-01"]);
    expect(m2.reduce((n, b) => n + b.amountCents, 0)).toBe(206_049);
  });

  it("a bill lost entirely fails the check: one bill, exactly one row, on its date", () => {
    const today = "2027-01-29";
    const data = personOf(today, monthlyOn(today, 31, 9_000, "STATE FARM", INS));
    const all = comingUpBills(detectionInputOf(data), 31).filter((b) =>
      /STATE FARM/i.test(b.merchant),
    );
    expect(all.length).toBeGreaterThanOrEqual(2);
    const kept = billsNextMonth(detectionInputOf(data)).filter((b) =>
      /STATE FARM/i.test(b.merchant),
    );
    expect(kept.map((b) => b.date)).toEqual(["2027-01-31"]);
  });

  it("the card reads this function", () => {
    const today = "2026-12-01";
    const data = personOf(today, monthlyOn(today, 1, 160_000, "AVALON RENT", RENT, true));
    const detector = DETECTORS.find(
      (d) => d.capability === "safe_to_spend" && d.topic === "low_balance",
    )!;
    const withCash = { ...data, accounts: [account("chk", "checking", 60_000)] };
    const card = detector.detect({
      profile: buildProfile(withCash),
      data: withCash,
      advice: false,
    });
    expect(card?.title).toContain("$600.00 against about $1,600.00 a month");
  });
});
