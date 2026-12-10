import { beforeEach, describe, expect, it } from "vitest";
import { INT4_MAX } from "@/config/bills";
import { classifyLine } from "./classify";
import {
  companyFees,
  duplicateCharges,
  findingsFor,
  priceRose,
  promoEnding,
  promoExpired,
  unplacedFeeCount,
  type RuleBill,
} from "./findings";
import { bill, line, note, resetIds, service } from "./rule-fixtures";

// The independent review of the findings rules (items 2, 4 to 8 and 16): each test is built from the
// input the review named.

const TODAY = "2026-12-09";
beforeEach(resetIds);

// A line classed the way the job classes it.
function classed(description: string, sectionHeading: string, amountCents: number) {
  const c = classifyLine({ description, sectionHeading, amountCents }, null);
  return line({
    description,
    sectionHeading,
    amountCents,
    chargeClass: c.chargeClass,
    classSource: c.source,
    pageRead: c.pageRead,
  });
}

describe("review 2: a heading alone never makes a company-fee finding", () => {
  it.each(["Monthly Fees", "Service Fees"])(
    '"Business Internet 79.99" under "%s" is not one, and is counted as could not tell',
    (heading) => {
      const b = bill({ lines: [classed("Business Internet", heading, 7999)] });
      expect(companyFees(b)).toEqual([]);
      const result = findingsFor(b, undefined, TODAY);
      expect(result.findings).toEqual([]);
      expect(result.hidden).toBe(1);
      expect(unplacedFeeCount(b)).toBe(1);
    },
  );

  it("counts nothing for fees too small to matter", () => {
    const b = bill({
      lines: [classed("Handling", "Service Fees", 100), line({ amountCents: 9000 })],
    });
    expect(unplacedFeeCount(b)).toBe(0);
  });
});

describe("review 4: an ended promotion is tied to the discount that went", () => {
  const discount = line.bind(null, {
    chargeClass: "discount",
    description: "New customer discount",
    amountCents: -2000,
    position: 7,
  });
  const earlier = (notes: RuleBill["notes"]) =>
    bill({ billDate: "2026-10-12", lines: [discount()], notes });
  const now = (lines: RuleBill["lines"] = []) => bill({ billDate: "2026-11-12", lines });

  it("is a finding when the sentence tied to that line gives a date between the two bills", () => {
    expect(
      promoExpired(now(), earlier([note({ onDate: "2026-11-01", linePosition: 7 })])),
    ).toHaveLength(1);
  });

  it.each([
    ["no link", { onDate: "2026-11-01", linePosition: null }],
    ["a link to another line", { onDate: "2026-11-01", linePosition: 3 }],
    ["a date on or before the earlier bill", { onDate: "2026-10-12", linePosition: 7 }],
    ["a date after this bill", { onDate: "2026-11-13", linePosition: 7 }],
    ["no date", { onDate: null, linePosition: 7 }],
  ])("is nothing with %s", (_, over) => {
    expect(promoExpired(now(), earlier([note(over)]))).toEqual([]);
  });

  it("is nothing when only the new bill has the sentence", () => {
    const later = bill({
      billDate: "2026-11-12",
      notes: [note({ onDate: "2026-11-01", linePosition: 7 })],
    });
    expect(promoExpired(later, earlier([]))).toEqual([]);
  });

  it("is nothing when a discount of the same amount is there under another label (a moved line)", () => {
    const moved = now([
      line({ chargeClass: "discount", description: "Loyalty discount", amountCents: -2000 }),
    ]);
    expect(promoExpired(moved, earlier([note({ onDate: "2026-11-01", linePosition: 7 })]))).toEqual(
      [],
    );
  });
});

describe("review 5: a promotion ends a discount, never a payment or a credit", () => {
  it.each(["payment", "credit", "recurring", "adjustment"] as const)(
    "a %s line the note points at gives the date and no amount",
    (chargeClass) => {
      const b = bill({
        lines: [
          line({ chargeClass, description: "Payment received", amountCents: -50_000, position: 4 }),
        ],
        notes: [note({ onDate: "2027-01-15", linePosition: 4 })],
      });
      const [found] = promoEnding(b, TODAY);
      expect(found).toMatchObject({ amountCents: 0, per: "none", lineIds: [] });
    },
  );

  it('is not "a discount worth about $500.00 a month" for "Payment received -500.00"', () => {
    const b = bill({
      lines: [{ ...classed("Payment received", "Account summary", -50_000), position: 4 }],
      notes: [note({ onDate: "2027-01-15", linePosition: 4 })],
    });
    expect(promoEnding(b, TODAY).map((f) => f.amountCents)).toEqual([0]);
  });
});

describe("review 6: ten lines under one service are ten lines", () => {
  it('"Digital Line 24.99" ten times under the bill\'s one service finds nothing', () => {
    const seats = Array.from({ length: 10 }, () =>
      line({ description: "Digital Line", amountCents: 2499, servicePosition: 2 }),
    );
    const counted = service({
      position: 2,
      kind: "phone_line",
      name: "Digital Line",
      lineCount: 10,
    });
    expect(duplicateCharges(bill({ services: [counted], lines: seats }), undefined)).toEqual([]);
    // And with no link at all.
    const loose = seats.map((l) => ({ ...l, servicePosition: null }));
    expect(duplicateCharges(bill({ services: [counted], lines: loose }), undefined)).toEqual([]);
  });
});

describe("review 7: what counts as a price rise", () => {
  const internet = (amountCents: number, over = {}) =>
    line({ description: "Business Internet", amountCents, ...over });
  const rise = (was: object, now: object, bills: [object, object] = [{}, {}]) =>
    priceRose(
      bill({ billDate: "2026-11-12", lines: [internet(9000, now)], ...bills[1] }),
      bill({ billDate: "2026-10-12", lines: [internet(8000, was)], ...bills[0] }),
    );

  it("is one when both lines print a month of the same length", () => {
    expect(rise({}, {})).toHaveLength(1);
  });

  it("is nothing when either line prints no period, or a part month stands against a whole one", () => {
    expect(rise({ periodStart: null, periodEnd: null }, {})).toEqual([]);
    expect(rise({}, { periodStart: null, periodEnd: null })).toEqual([]);
    // 12 days, and 27: part months against November's 30.
    expect(rise({ periodStart: "2026-10-20", periodEnd: "2026-10-31" }, {})).toEqual([]);
    expect(rise({ periodStart: "2026-10-05", periodEnd: "2026-10-31" }, {})).toEqual([]);
    expect(rise({}, { periodStart: "2026-11-01", periodEnd: "2026-11-15" })).toEqual([]);
    // Two months of 45 days is not "a month" either unless they are exactly as long.
    expect(rise({ periodStart: "2026-09-01", periodEnd: "2026-10-15" }, {})).toEqual([]);
  });

  it("takes two whole months as the same length, whatever their days", () => {
    expect(rise({ periodStart: "2026-10-18", periodEnd: "2026-11-17" }, {})).toHaveLength(1);
    expect(rise({ periodStart: "2026-02-01", periodEnd: "2026-02-28" }, {})).toHaveLength(1);
  });

  it("never matches a blank label", () => {
    expect(rise({ description: "" }, { description: "" })).toEqual([]);
    expect(rise({ description: " - " }, { description: " - " })).toEqual([]);
  });

  it('keeps digit groups apart: "Line 1-2" is not "Line 12"', () => {
    expect(rise({ description: "Voice Line 1-2" }, { description: "Voice Line 12" })).toEqual([]);
    expect(
      rise({ description: "Voice Line 1-2" }, { description: "Voice line 1 - 2" }),
    ).toHaveLength(1);
  });

  describe("when the bill lists services", () => {
    const withService = (over = {}) => [service({ position: 2, ...over })];
    const on = { servicePosition: 2 };

    it("is one when both lines are tied to the same service, unchanged", () => {
      expect(rise(on, on, [{ services: withService() }, { services: withService() }])).toHaveLength(
        1,
      );
    });

    it.each([
      ["the speed went up", { speedDownMbps: 500 }],
      ["the upload speed changed", { speedUpMbps: 100 }],
      ["there are more lines", { lineCount: 3 }],
      ["it is another plan", { name: "Business Internet 500" }],
      ["it is another kind of service", { kind: "phone_line" }],
    ])("is nothing when %s", (_, over) => {
      expect(rise(on, on, [{ services: withService() }, { services: withService(over) }])).toEqual(
        [],
      );
    });

    it("is nothing when either line is not tied to a service", () => {
      const both: [object, object] = [{ services: withService() }, { services: withService() }];
      expect(rise({}, on, both)).toEqual([]);
      expect(rise(on, {}, both)).toEqual([]);
      expect(rise(on, on, [{ services: [] }, { services: withService() }])).toEqual([]);
    });
  });
});

describe("review 8: rules that need the whole bill run only when it is complete", () => {
  const complete = (over: Partial<RuleBill>, which: "no total" | "total not in the file") => ({
    ...bill(over),
    ...(which === "no total" ? { sumChecked: false, totalInFile: false } : { totalInFile: false }),
  });
  const internet = (amountCents: number) => line({ description: "Business Internet", amountCents });
  const visit = () =>
    line({ description: "Service call", chargeClass: "one_time", amountCents: 14_900 });
  const discount = () =>
    line({
      chargeClass: "discount",
      description: "New customer discount",
      amountCents: -2000,
      position: 7,
    });

  const before = () => ({
    billDate: "2026-10-12",
    lines: [internet(8000), visit(), discount()],
    notes: [note({ onDate: "2026-11-01", linePosition: 7 })],
  });
  const after = () => ({
    billDate: "2026-11-12",
    services: [],
    lines: [internet(9000), visit()],
  });

  it("all three fire when both bills are complete", () => {
    const [a, b] = [bill(before()), bill(after())];
    expect(priceRose(b, a)).toHaveLength(1);
    expect(promoExpired(b, a)).toHaveLength(1);
    expect(duplicateCharges(b, a)).toHaveLength(1);
  });

  it.each(["no total", "total not in the file"] as const)(
    "none fires with %s on either bill",
    (which) => {
      for (const [a, b] of [
        [complete(before(), which), bill(after())],
        [bill(before()), complete(after(), which)],
      ]) {
        expect(priceRose(b, a)).toEqual([]);
        expect(promoExpired(b, a)).toEqual([]);
        expect(duplicateCharges(b, a)).toEqual([]);
      }
    },
  );

  it("the rules that need only one line still run, less surely", () => {
    const b = complete(
      { lines: [line({ chargeClass: "late_fee", amountCents: 999 })] },
      "no total",
    );
    expect(findingsFor(b, undefined, TODAY).findings.map((f) => [f.code, f.confidencePct])).toEqual(
      [["late_fee", 75]],
    );
  });
});

describe("review 16: a finding's amount never overflows a whole-number column", () => {
  it("is capped", () => {
    const huge = Array.from({ length: 40 }, (_, i) =>
      line({
        chargeClass: "company_fee",
        classSource: "label_list",
        pageRead: true,
        amountCents: 99_999_999,
        description: `Fee ${i}`,
      }),
    );
    const [fee] = companyFees(bill({ lines: huge }));
    expect(fee.amountCents).toBe(INT4_MAX);
    expect(Number(fee.facts.cents)).toBeLessThanOrEqual(INT4_MAX);
    expect(Number(fee.facts.beforeTaxCents)).toBeLessThanOrEqual(INT4_MAX);
  });
});
