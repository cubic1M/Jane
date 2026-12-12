import { describe, expect, it } from "vitest";
import {
  companyFees,
  findingsFor,
  isComplete,
  lateFees,
  priceComparisons,
  priceRose,
  promoEnding,
  promoExpired,
  unplacedFeeCount,
} from "./findings";
import { reportItem } from "./report";
import { bill, line, note, resetIds, service } from "./rule-fixtures";

// The second independent read of the bill check (F1 to F12): things Jane could say that the bill does not
// support. Each test names the item it covers.

const internet = (cents: number, over = {}) =>
  line({ description: "Business Internet 300", amountCents: cents, ...over });
// This bill, and the bill before it: about a month apart.
const now = (lines: ReturnType<typeof line>[], over = {}) =>
  bill({ billDate: "2026-11-12", lines, ...over });
const before = (lines: ReturnType<typeof line>[], over = {}) =>
  bill({ billDate: "2026-10-12", lines, ...over });
// Lines that print no period of their own, as most bills do (it is once, in the header).
const noPeriod = { periodStart: null, periodEnd: null };

describe("F1: a price check is listed only when it held a charge against the bill before", () => {
  it("counts the monthly charges it compared, so a report can say so", () => {
    expect(priceComparisons(now([internet(9999)]), before([internet(8999)]))).toBe(1);
    expect(priceComparisons(now([internet(9999)]), undefined)).toBe(0);
  });

  it("compared nothing, and found nothing, when no line prints its period and the headers print none", () => {
    const a = now([internet(9999, noPeriod)]);
    const b = before([internet(8999, noPeriod)]);
    expect(priceComparisons(a, b)).toBe(0);
    expect(priceRose(a, b)).toEqual([]);
    // The report is told so: no "no monthly charge was higher" line is made from it.
    expect(findingsFor(a, b, "2026-11-12").looked).toMatchObject({
      earlierBillDate: "2026-10-12",
      priceCompared: 0,
    });
  });

  it("uses the header's period for a line that prints none, when both headers are whole months", () => {
    const a = now([internet(9999, noPeriod)], {
      periodStart: "2026-11-12",
      periodEnd: "2026-12-11",
    });
    const b = before([internet(8999, noPeriod)], {
      periodStart: "2026-10-12",
      periodEnd: "2026-11-11",
    });
    expect(priceComparisons(a, b)).toBe(1);
    expect(priceRose(a, b)).toHaveLength(1);
  });

  it("does not compare a part month with a whole one, by the header or by the line", () => {
    const whole = { periodStart: "2026-11-12", periodEnd: "2026-12-11" };
    const part = { periodStart: "2026-10-25", periodEnd: "2026-11-11" };
    const a = now([internet(9999, noPeriod)], whole);
    const b = before([internet(2999, noPeriod)], part);
    expect(priceComparisons(a, b)).toBe(0);
    expect(priceRose(a, b)).toEqual([]);
    expect(priceRose(b, a)).toEqual([]);
    // Two part months are not months either, whatever their length.
    const part2 = { periodStart: "2026-11-12", periodEnd: "2026-11-29" };
    expect(priceComparisons(now([internet(9999, noPeriod)], part2), b)).toBe(0);
    // A line's own period wins over the header's: a whole month on a part-month bill still compares.
    const own = internet(9999, { periodStart: "2026-11-12", periodEnd: "2026-12-11" });
    const was = internet(8999, { periodStart: "2026-10-12", periodEnd: "2026-11-11" });
    expect(priceComparisons(now([own], part2), before([was], part))).toBe(1);
  });

  it("does not call two equal stretches of days a month when they are not one (a quarter, a week)", () => {
    const quarter = (start: string, end: string) =>
      internet(9999, { periodStart: start, periodEnd: end });
    expect(
      priceComparisons(
        now([quarter("2026-08-12", "2026-11-09")]),
        before([quarter("2026-05-12", "2026-08-09")]),
      ),
    ).toBe(0);
  });
});

describe("F3a: two sites under one account are not one service", () => {
  const site = (over = {}) =>
    service({ position: 1, kind: "internet", name: "Business Internet 300", ...over });
  const tied = (cents: number) => internet(cents, { servicePosition: 1 });

  it("needs the same place where each bill prints one", () => {
    const a = now([tied(9999)], { services: [site({ serviceAddress: "12 Pier Road, Suite 4" })] });
    const same = before([tied(8999)], {
      services: [site({ serviceAddress: "12 pier road suite 4" })],
    });
    const other = before([tied(8999)], {
      services: [site({ serviceAddress: "400 Harbor Way" })],
    });
    expect(priceRose(a, same)).toHaveLength(1);
    expect(priceRose(a, other)).toEqual([]);
    const numberA = now([tied(9999)], { services: [site({ phoneNumber: "(415) 555-0142" })] });
    const numberB = before([tied(8999)], { services: [site({ phoneNumber: "415-555-0199" })] });
    expect(priceRose(numberA, numberB)).toEqual([]);
    expect(
      priceRose(
        numberA,
        before([tied(8999)], { services: [site({ phoneNumber: "415.555.0142" })] }),
      ),
    ).toHaveLength(1);
  });

  it("leaves a lone service alone when only one bill prints where it is", () => {
    const a = now([tied(9999)], { services: [site({ serviceAddress: "12 Pier Road" })] });
    const b = before([tied(8999)], { services: [site()] });
    expect(priceRose(a, b)).toHaveLength(1);
  });

  it("will not tell two like services apart unless both print the same place", () => {
    // Two sites with the same plan on one bill: which charge was which is only known by the place.
    const two = (a: string | null, b: string | null) => [
      site({ position: 1, serviceAddress: a }),
      site({ position: 2, serviceAddress: b }),
    ];
    const lines = (first: number, second: number) => [
      internet(first, { servicePosition: 1, description: "Business Internet 300 site A" }),
      internet(second, { servicePosition: 2, description: "Business Internet 300 site B" }),
    ];
    const noPlaces = priceRose(
      now(lines(9999, 8999), { services: two(null, null) }),
      before(lines(8999, 8999), { services: two(null, null) }),
    );
    expect(noPlaces).toEqual([]);
    const placed = priceRose(
      now(lines(9999, 8999), { services: two("A Street", "B Street") }),
      before(lines(8999, 8999), { services: two("A Street", "B Street") }),
    );
    expect(placed).toHaveLength(1);
    // The same two places the other way round is a different pairing.
    const swapped = priceRose(
      now(lines(9999, 8999), { services: two("A Street", "B Street") }),
      before(lines(8999, 8999), { services: two("B Street", "A Street") }),
    );
    expect(swapped).toEqual([]);
  });
});

describe("F3b: the bill before is the bill of the previous period", () => {
  const rose = (earlierDate: string, billDate: string) =>
    priceRose(
      bill({ billDate, lines: [internet(9999)] }),
      bill({ billDate: earlierDate, lines: [internet(8999)] }),
    ).length;

  it("holds about a month apart, across a month end and a year end", () => {
    expect(rose("2026-10-12", "2026-11-12")).toBe(1);
    expect(rose("2026-12-28", "2027-01-27")).toBe(1); // across the year
    expect(rose("2026-01-31", "2026-03-03")).toBe(1); // across February: 31 days
    expect(rose("2028-02-01", "2028-03-02")).toBe(1); // a leap February
    expect(rose("2026-10-12", "2026-11-26")).toBe(1); // 45 days
    expect(rose("2026-10-12", "2026-11-27")).toBe(0); // 46 days
    expect(rose("2026-10-23", "2026-11-12")).toBe(1); // 20 days
    expect(rose("2026-10-24", "2026-11-12")).toBe(0); // 19 days: a corrected copy, not the bill before
  });

  it("does not hold a bill against one from months ago, however it was filed", () => {
    expect(rose("2026-08-12", "2026-11-12")).toBe(0);
    expect(rose("2025-11-12", "2026-11-12")).toBe(0);
    expect(rose("2026-01-31", "2026-03-31")).toBe(0);
  });

  it("is the same for a discount that is gone from this bill", () => {
    const promo = (date: string) => note({ kind: "promo_end", onDate: date, linePosition: 1 });
    const gone = (earlierDate: string) =>
      promoExpired(
        bill({ billDate: "2026-11-12", lines: [] }),
        bill({
          billDate: earlierDate,
          lines: [
            line({
              position: 1,
              chargeClass: "discount",
              amountCents: -2000,
              description: "Promotional discount",
            }),
          ],
          notes: [promo("2026-11-01")],
        }),
      ).length;
    expect(gone("2026-10-12")).toBe(1);
    expect(gone("2026-08-12")).toBe(0);
  });
});

describe("F3c: a change in how many is not a change in price", () => {
  const seats = (n: number, each: number, over = {}) =>
    line({
      description: "Hosted voice seats",
      amountCents: n * each,
      quote: `Hosted voice seats Nov 1 - Nov 30 ${n} x $${(each / 100).toFixed(2)} $${((n * each) / 100).toFixed(2)}`,
      ...over,
    });

  it("does not read twelve seats becoming fourteen as a price rise, with no services listed", () => {
    expect(priceRose(now([seats(14, 2500)]), before([seats(12, 2500)]))).toEqual([]);
    expect(priceRose(now([seats(12, 2800)]), before([seats(12, 2500)]))).toHaveLength(1);
  });

  it("does not fire when the count is on one line only, or can not be read", () => {
    const flat = line({
      description: "Hosted voice seats",
      amountCents: 30000,
      quote: "Hosted voice seats $300.00",
    });
    expect(priceRose(now([seats(14, 2500)]), before([flat]))).toEqual([]);
    const unreadable = (cents: number) =>
      line({
        description: "Hosted voice seats",
        amountCents: cents,
        quote: `Hosted voice seats Qty $${(cents / 100).toFixed(2)}`,
      });
    expect(priceRose(now([unreadable(35000)]), before([unreadable(30000)]))).toEqual([]);
  });

  it("still compares flat charges that say nothing of a count", () => {
    expect(priceRose(now([internet(9999)]), before([internet(8999)]))).toHaveLength(1);
  });

  it("holds when the bills list services too: the line's own count still has to agree", () => {
    const svc = service({ position: 1, kind: "internet", lineCount: null });
    const a = now([seats(14, 2500, { servicePosition: 1 })], { services: [svc] });
    const b = before([seats(12, 2500, { servicePosition: 1 })], { services: [svc] });
    expect(priceRose(a, b)).toEqual([]);
  });
});

describe("F6: a promotion is called a month's worth only when its line says it is a month", () => {
  const discount = (over = {}) =>
    line({
      position: 1,
      chargeClass: "discount",
      amountCents: -2000,
      description: "Promotional discount",
      ...over,
    });
  const ending = (b: ReturnType<typeof bill>) =>
    promoEnding(b, "2026-12-09").filter((f) => f.code === "promo_ending");

  it("says a month when the discount line prints a month, and not otherwise", () => {
    const sentence = note({ kind: "promo_end", onDate: "2027-01-15", linePosition: 1 });
    const monthly = ending(bill({ lines: [discount()], notes: [sentence] }));
    expect(monthly[0]).toMatchObject({ amountCents: 2000, per: "month" });
    const unstated = ending(
      bill({ lines: [discount({ periodStart: null, periodEnd: null })], notes: [sentence] }),
    );
    expect(unstated[0]).toMatchObject({ amountCents: 2000, per: "once" });
    const week = ending(
      bill({
        lines: [discount({ periodStart: "2026-11-12", periodEnd: "2026-11-18" })],
        notes: [sentence],
      }),
    );
    expect(week[0].per).toBe("once");
  });

  it("is worded without 'a month' when the line does not show one", () => {
    const sentence = note({ kind: "promo_end", onDate: "2027-01-15", linePosition: 1 });
    const text = (over: object) => {
      const [f] = ending(bill({ lines: [discount(over)], notes: [sentence] }));
      const item = reportItem(f);
      return `${item.title} ${item.detail} ${item.amount}`;
    };
    expect(text({})).toContain("a month");
    expect(text({ periodStart: null, periodEnd: null })).not.toMatch(/a month/);
  });

  it("is worded the same way for a discount that is gone", () => {
    const earlier = (over: object) =>
      bill({
        billDate: "2026-10-12",
        lines: [discount(over)],
        notes: [note({ kind: "promo_end", onDate: "2026-11-01", linePosition: 1 })],
      });
    const [month] = promoExpired(bill({ billDate: "2026-11-12", lines: [] }), earlier({}));
    expect(reportItem(month).title).toMatch(/a month on the bill before/);
    const [unstated] = promoExpired(
      bill({ billDate: "2026-11-12", lines: [] }),
      earlier({ periodStart: null, periodEnd: null }),
    );
    expect(reportItem(unstated).title).not.toMatch(/a month/);
  });
});

describe("F8: a late fee the bill itself credits is not shown", () => {
  const late = (over = {}) =>
    line({ chargeClass: "late_fee", amountCents: 999, description: "Late payment fee", ...over });

  it("is not shown when a credit for the same amount is on the bill", () => {
    const credit = line({
      chargeClass: "credit",
      amountCents: -999,
      description: "Account credit",
    });
    expect(lateFees(bill({ lines: [late(), credit] }))).toEqual([]);
  });

  it("is not shown when a credit or a waiver says it is for a late fee", () => {
    for (const label of ["Late fee credit", "Late charge waived", "Waiver - past due fee"]) {
      const credit = line({ chargeClass: "credit", amountCents: -500, description: label });
      expect(lateFees(bill({ lines: [late(), credit] })), label).toEqual([]);
    }
    // A fee that says it is waived in its own label.
    expect(lateFees(bill({ lines: [late({ description: "Late fee (waived)" })] }))).toEqual([]);
  });

  it("is shown beside a credit that is for something else, and beside a payment", () => {
    const other = line({ chargeClass: "credit", amountCents: -500, description: "Outage credit" });
    const payment = line({
      chargeClass: "payment",
      amountCents: -999,
      description: "Payment, thank you",
    });
    expect(lateFees(bill({ lines: [late(), other, payment] }))).toHaveLength(1);
  });

  it("is counted, so the report says it was seen and credited, not that there was none", () => {
    const credit = line({
      chargeClass: "credit",
      amountCents: -999,
      description: "Account credit",
    });
    const found = findingsFor(bill({ lines: [late(), credit] }), undefined, "2026-12-09");
    expect(found.findings).toEqual([]);
    expect(found.looked.lateFeeCredited).toBe(1);
    expect(
      findingsFor(bill({ lines: [line()] }), undefined, "2026-12-09").looked.lateFeeCredited,
    ).toBe(0);
  });
});

describe("F12: nothing that divides by the charges before tax is made without the sum check", () => {
  const fee = (cents: number) =>
    line({
      chargeClass: "company_fee",
      classSource: "label_list",
      amountCents: cents,
      description: "Regulatory cost recovery",
    });
  const lines = () => [line({ amountCents: 10000 }), fee(1100)];

  it("makes the company-fee finding only for a bill whose lines add up to its stated total", () => {
    expect(companyFees(bill({ lines: lines() }))).toHaveLength(1);
    expect(companyFees(bill({ lines: lines(), sumChecked: false, totalInFile: false }))).toEqual(
      [],
    );
  });

  it("does not count fees it could not place when it could not measure them either", () => {
    const unlisted = line({
      chargeClass: "unlisted_fee",
      classSource: "heading",
      amountCents: 1500,
    });
    const base = { lines: [line({ amountCents: 10000 }), unlisted] };
    expect(unplacedFeeCount(bill(base))).toBe(1);
    expect(unplacedFeeCount(bill({ ...base, sumChecked: false, totalInFile: false }))).toBe(0);
  });
});

describe("F11: a bill whose own balance does not add up is not complete", () => {
  it("needs previous balance, payments, new charges and total due to agree where all four are printed", () => {
    expect(isComplete(bill())).toBe(true);
    expect(isComplete(bill({ statementAddsUp: true }))).toBe(true);
    expect(isComplete(bill({ statementAddsUp: null }))).toBe(true);
    expect(isComplete(bill({ statementAddsUp: false }))).toBe(false);
  });

  it("then makes none of the findings that need a complete reading", () => {
    const a = now([internet(9999)], { statementAddsUp: false });
    const b = before([internet(8999)]);
    expect(priceRose(a, b)).toEqual([]);
    expect(priceRose(b, a)).toEqual([]);
    resetIds();
  });
});
