import { describe, expect, it } from "vitest";
import { checkGuardrails } from "@/lib/guardrails";
import { localTime } from "@/lib/jane-agent/quiet-hours";
import { FINDING_CODES, type FindingCode } from "@/config/bills";
import { findingsFor, promoEnding, type Finding, type Looked } from "./findings";
import { buildReport, longDay, REASON_TEXT, reportItem, type BillSummary } from "./report";
import { bill, line, note } from "./rule-fixtures";

// The words a person reads. Every sentence is a template: it is held to the guardrails and to a list
// of things it must never say, across every finding and a wide range of amounts.

const AMOUNTS = [
  0, 1, 5, 99, 100, 999, 1000, 1527, 5800, 12_345, 99_999, 100_000, 1_234_567, 99_999_999,
];

const facts = (code: FindingCode, cents: number): Record<string, string | number> => ({
  cents,
  fromCents: cents,
  toCents: cents + 1000,
  beforeTaxCents: cents * 10 + 1,
  feeCount: 2,
  shareTenths: 74,
  count: 3,
  date: "2027-02-20",
  ...(code === "promo_expired" ? { earlierBillDate: "2026-10-12" } : {}),
  ...(code === "price_rose" ? { earlierBillDate: "2026-10-12" } : {}),
});

function finding(code: FindingCode, cents: number, over: Partial<Finding> = {}): Finding {
  return {
    code,
    kind: "check",
    amountCents: cents,
    per: "month",
    confidencePct: 85,
    lineIds: ["a"],
    noteIds: [],
    facts: facts(code, cents),
    ...over,
  };
}

const sentences = (item: ReturnType<typeof reportItem>) => [
  item.title,
  item.detail,
  item.amount ?? "",
];

// What a report must never say: an instruction, a promise, or advice.
const FORBIDDEN = [
  /\b(you|they) should\b/i,
  /\bswitch(ing)?\b/i,
  /\bcancel(l?ing)?\b/i,
  /\bmove (to|your)\b/i,
  /\b(fil(e|ing) (a|an|the|your|for)|dispute|disputing|negotiat\w*|complain\w*)\b/i,
  /\b(call|contact|ask) (your|the|them)\b/i,
  /\byou will (save|get|pay)\b/i,
  /\bguarantee\w*\b/i,
  /\bwill save\b/i,
  /\bshould (be )?(refunded|removed|lower)\b/i,
  /\bcheaper\b/i,
  /\boverchar\w*\b/i,
  /\bwhat (others|other businesses|similar)\b/i,
];

describe("every sentence a finding can produce", () => {
  const cases = FINDING_CODES.flatMap((code) =>
    AMOUNTS.flatMap((cents) => [[code, cents, "month"] as const, [code, cents, "once"] as const]),
  );

  it.each(cases)(
    "%s at %i cents, %s, passes the guardrails and says nothing it must not",
    (code, cents, per) => {
      const f = finding(code, cents, { per, amountCents: cents });
      // The untied promotion has no amount at all.
      const variants =
        code === "promo_ending" ? [f, { ...f, amountCents: 0, per: "none" as const }] : [f];
      for (const variant of variants) {
        const item = reportItem(variant);
        const allowed = [cents, cents + 1000, cents * 10 + 1];
        for (const text of sentences(item)) {
          expect(checkGuardrails(text, allowed), text).toEqual({ ok: true });
          for (const banned of FORBIDDEN) expect(text, `${banned}`).not.toMatch(banned);
        }
      }
    },
  );

  it("says the amount as about, and a month, never as a promise", () => {
    expect(reportItem(finding("company_fee", 1527)).amount).toBe("about $15.27 a month");
    expect(reportItem(finding("late_fee", 999, { per: "once" })).amount).toBe("$9.99");
    expect(reportItem(finding("contract_ending", 0, { per: "none" })).amount).toBeNull();
  });

  it("holds no text from the bill: only numbers, dates and a few fixed words", () => {
    // The facts carry no strings but dates; a label could not get into a sentence.
    for (const code of FINDING_CODES) {
      for (const value of Object.values(facts(code, 100))) {
        if (typeof value === "string") expect(value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });
});

describe("the wording", () => {
  it("reads as plain sentences", () => {
    const item = (code: FindingCode, over: Partial<Finding> = {}) =>
      reportItem(finding(code, 1527, over));
    expect(item("company_fee").title).toBe("Company-set fees add up to about $15.27 a month");
    expect(item("company_fee").detail).toContain("not taxes, and not required by a government");
    expect(item("price_rose").title).toBe("One monthly charge went up by about $15.27");
    expect(item("price_rose").detail).toBe(
      "It was $15.27 on the bill dated Oct 12, 2026 and is $25.27 on this one.",
    );
    expect(item("late_fee").title).toBe("A late fee of $15.27 is on this bill");
    expect(item("promo_ending").title).toBe(
      "A discount worth about $15.27 a month is stated to end on Feb 20, 2027",
    );
    expect(item("promo_ending", { amountCents: 0, per: "none" }).title).toBe(
      "The bill states a promotion ends on Feb 20, 2027",
    );
    expect(item("contract_ending").title).toBe(
      "The bill states an agreement ending on Feb 20, 2027",
    );
    expect(item("duplicate_charge").title).toBe("The same charge of $15.27 appears 3 times");
    expect(
      item("duplicate_charge", { facts: { cents: 1527, earlierBillDate: "2026-10-12" } }).title,
    ).toBe("The same one-time charge of $15.27 was on the bill dated Oct 12, 2026 too");
    expect(item("promo_expired").title).toContain("on the bill before is not on this one");
  });

  it("says one fee in the singular", () => {
    const one = reportItem(
      finding("company_fee", 700, { facts: { ...facts("company_fee", 700), feeCount: 1 } }),
    );
    expect(one.detail).toMatch(/^1 charge on this bill is set by the company itself/);
  });

  it("writes a day without a clock or a timezone", () => {
    expect(longDay("2026-12-31")).toBe("Dec 31, 2026");
    expect(longDay("2028-02-29")).toBe("Feb 29, 2028");
    expect(longDay("2027-01-01")).toBe("Jan 1, 2027");
  });
});

const read: BillSummary = {
  status: "read",
  reason: null,
  checkLevel: "text_checked",
  sumChecked: true,
  complete: true,
  balanceOff: false,
  hasFeeList: true,
  hasContractSentence: true,
  unusedDates: 0,
};
// What the rules really looked at on a bill whose every check could run: three monthly charges held
// against the bill before, and lines tied to a service.
const LOOKED: Looked = {
  earlierBillDate: "2026-10-12",
  priceCompared: 3,
  repeatLines: 2,
  lateFeeCredited: 0,
};
const NOTHING = { findings: [], hidden: 0, looked: LOOKED };

describe("the report", () => {
  it("says plainly that nothing is wrong, and what it looked at, when every check could run", () => {
    const report = buildReport(read, NOTHING);
    expect(report).toMatchObject({
      state: "nothing",
      headline: "Jane checked this bill and found nothing to flag.",
      items: [],
      hidden: 0,
    });
    expect(report.checked).toEqual([
      "The lines add up to the charges the bill states.",
      "Jane saw no late fee on this bill.",
      "Jane saw no company-set fees large enough to stand out.",
      "Jane saw no promotion end date on this bill within the next 60 days.",
      "Jane saw no agreement end date on this bill within the next 90 days.",
      "Jane saw no charge listed twice for the same service.",
      "Jane compared 3 monthly charges with the bill dated Oct 12, 2026, and none was higher by enough to flag.",
    ]);
    expect(report.notChecked).toEqual([]);
  });

  it("(review 9) says it was read from a picture, and lists nothing it could not have checked", () => {
    const report = buildReport(
      {
        ...read,
        checkLevel: "image",
        sumChecked: false,
        complete: false,
        hasFeeList: false,
        hasContractSentence: false,
      },
      NOTHING,
    );
    expect(report.headline).toBe("Jane read this bill from a picture and found nothing to flag.");
    expect(report.checked).toEqual([
      "Jane saw no late fee on this bill.",
      "Jane saw no promotion end date on this bill within the next 60 days.",
    ]);
    expect(report.notChecked.join(" ")).toMatch(/picture or a scan/);
    expect(report.notChecked.join(" ")).toMatch(/states no total/);
    expect(report.notChecked.join(" ")).toMatch(
      /Price changes, ended discounts and charges listed twice/,
    );
    expect(report.notChecked.join(" ")).toMatch(/no list of this provider's fees/);
    expect(report.notChecked.join(" ")).toMatch(/no end date for an agreement/);
  });

  it("(review 9) never says 'nothing to flag' when something could not be confirmed", () => {
    for (const hidden of [1, 3]) {
      const report = buildReport(read, { ...NOTHING, hidden });
      expect(report.headline).toBe("Jane found nothing it was sure enough to flag.");
      expect(report.headline).not.toContain("nothing to flag");
      expect(report.notChecked.at(-1)).toMatch(/could not be confirmed/);
    }
    // Even from a picture.
    expect(buildReport({ ...read, checkLevel: "scan" }, { ...NOTHING, hidden: 1 }).headline).toBe(
      "Jane found nothing it was sure enough to flag.",
    );
  });

  const NO_EARLIER = { ...LOOKED, earlierBillDate: null, priceCompared: 0 };
  const NONE_MATCHED = { ...LOOKED, priceCompared: 0 };
  const NO_TIED_LINE = { ...LOOKED, repeatLines: 0 };
  it.each([
    [
      "the reading is not complete",
      { complete: false },
      LOOKED,
      [/charge listed twice/, /compared .* monthly/],
    ],
    ["no line is tied to a service", {}, NO_TIED_LINE, [/charge listed twice/]],
    ["there is no bill before", {}, NO_EARLIER, [/compared .* monthly/]],
    [
      "the bill before had no charge to match (the periods or labels did not line up)",
      {},
      NONE_MATCHED,
      [/compared .* monthly/],
    ],
    ["the vendor has no fee list", { hasFeeList: false }, LOOKED, [/company-set fees/]],
    [
      "the bill states no total to measure the fees against",
      { sumChecked: false, complete: false },
      LOOKED,
      [/company-set fees/, /add up to the charges/],
    ],
    [
      "no sentence gives an agreement's end",
      { hasContractSentence: false },
      LOOKED,
      [/agreement end date/],
    ],
  ])("(review 9) does not list a check that did not run: %s", (_, over, looked, absent) => {
    const report = buildReport({ ...read, ...over }, { ...NOTHING, looked });
    for (const pattern of absent) expect(report.checked.join(" ")).not.toMatch(pattern);
    expect(report.notChecked.length).toBeGreaterThan(0);
  });

  it("(F1) says why price changes were not checked when no charge could be held against the bill before", () => {
    const text = (looked: Looked) => buildReport(read, { ...NOTHING, looked }).notChecked.join(" ");
    expect(text(NO_EARLIER)).toMatch(/need the bill before from the same account/);
    expect(text(NONE_MATCHED)).toMatch(
      /could not match any monthly charge on this bill to the same charge on the bill dated Oct 12, 2026/,
    );
    expect(text(LOOKED)).not.toMatch(/monthly charge|bill before/);
  });

  it("(F11) says a balance that does not add up is why the reading is not complete", () => {
    const report = buildReport({ ...read, complete: false, balanceOff: true }, NOTHING);
    expect(report.notChecked.join(" ")).toMatch(
      /previous balance, payments, new charges and total due/,
    );
    expect(report.checked.join(" ")).not.toMatch(/charge listed twice|compared/);
  });

  it("(F8) says a late fee the bill itself credits was not flagged, not that there was none", () => {
    const credited = buildReport(read, { ...NOTHING, looked: { ...LOOKED, lateFeeCredited: 1 } });
    expect(credited.checked).toContain(
      "A late fee on this bill has a credit or a waiver beside it on the same bill, so Jane did not flag it.",
    );
    expect(credited.checked.join(" ")).not.toMatch(/saw no late fee/);
  });

  it("says when a date on the bill was not used", () => {
    expect(buildReport({ ...read, unusedDates: 1 }, NOTHING).notChecked).toEqual([
      "1 date on the bill was printed without a year, or as a range, so it was not used.",
    ]);
    expect(buildReport({ ...read, unusedDates: 2 }, NOTHING).notChecked[0]).toMatch(
      /^2 dates .* were/,
    );
  });

  it("says nothing it must not in any sentence it can produce", () => {
    const flags = [
      "sumChecked",
      "complete",
      "balanceOff",
      "hasFeeList",
      "hasContractSentence",
    ] as const;
    for (let mask = 0; mask < 2 ** (flags.length + 3); mask++) {
      const summary: BillSummary = {
        ...read,
        unusedDates: mask % 3,
        checkLevel: mask % 2 ? "scan" : "text_checked",
      };
      flags.forEach((flag, i) => (summary[flag] = Boolean(mask & (1 << i))));
      const looked = {
        earlierBillDate: mask & (1 << 5) ? "2026-10-12" : null,
        priceCompared: mask & (1 << 6) ? 2 : 0,
        repeatLines: mask & (1 << 7) ? 2 : 0,
        lateFeeCredited: mask % 2,
      };
      const report = buildReport(summary, { findings: [], hidden: mask % 3, looked });
      for (const text of [report.headline, ...report.checked, ...report.notChecked]) {
        expect(checkGuardrails(text, []), text).toEqual({ ok: true });
        for (const banned of FORBIDDEN) expect(text).not.toMatch(banned);
      }
    }
  });

  it("lists findings with their percent, in the order given", () => {
    const found = [
      finding("late_fee", 999, { per: "once", confidencePct: 90 }),
      finding("company_fee", 1527, { confidencePct: 50 }),
    ];
    const report = buildReport(read, { ...NOTHING, findings: found, hidden: 1 });
    expect(report.state).toBe("findings");
    expect(report.headline).toBe("2 things on this bill may be worth a look.");
    expect(report.items.map((i) => [i.code, i.confidencePct])).toEqual([
      ["late_fee", 90],
      ["company_fee", 50],
    ]);
    expect(buildReport(read, { ...NOTHING, findings: [found[0]] }).headline).toBe(
      "1 thing on this bill may be worth a look.",
    );
  });

  it("makes no findings from a reading that could not be checked, and says why", () => {
    for (const reason of Object.keys(REASON_TEXT)) {
      const report = buildReport(
        { ...read, status: "needs_review", reason },
        { ...NOTHING, findings: [finding("late_fee", 999)] },
      );
      expect(report.state).toBe("needs_review");
      expect(report.items).toEqual([]);
      expect(report.notChecked).toEqual([REASON_TEXT[reason]]);
    }
    const unknown = buildReport({ ...read, status: "needs_review", reason: "mystery" }, NOTHING);
    expect(unknown.notChecked).toEqual(["Jane could not use this reading."]);
  });

  it("says a failed or a waiting bill plainly", () => {
    expect(buildReport({ ...read, status: "failed", reason: "not_a_bill" }, NOTHING)).toMatchObject(
      {
        state: "failed",
        headline: "This does not look like a phone or internet bill.",
      },
    );
    for (const status of ["uploaded", "reading"] as const) {
      expect(buildReport({ ...read, status }, NOTHING)).toMatchObject({
        state: "reading",
        headline: "Jane is reading this bill.",
      });
    }
  });

  it("holds every reason text to the same rules as the findings", () => {
    for (const text of Object.values(REASON_TEXT)) {
      expect(checkGuardrails(text, []), text).toEqual({ ok: true });
      for (const banned of FORBIDDEN) expect(text).not.toMatch(banned);
    }
  });
});

describe("the person's day, on either side of UTC midnight", () => {
  // At 00:30 UTC on Dec 10 it is still Dec 9 in Los Angeles (and Dec 10 in London). A promotion
  // that ends "today" must not vanish for someone whose evening it still is.
  const ends = (onDate: string, now: string, timezone: string | null) => {
    const today = localTime(new Date(now), timezone).date;
    const b = bill({
      lines: [line({ chargeClass: "discount", amountCents: -500, position: 1 })],
      notes: [note({ onDate, linePosition: 1 })],
    });
    return promoEnding(b, today).length;
  };

  it("keeps a promotion ending today for a US evening that is already tomorrow in UTC", () => {
    expect(ends("2026-12-09", "2026-12-10T00:30:00Z", "America/Los_Angeles")).toBe(1);
    expect(ends("2026-12-09", "2026-12-10T00:30:00Z", null)).toBe(1);
    expect(ends("2026-12-09", "2026-12-10T00:30:00Z", "UTC")).toBe(0);
  });

  it("moves to the next day when the person's own midnight passes", () => {
    expect(ends("2026-12-09", "2026-12-10T07:59:59Z", "America/Los_Angeles")).toBe(1);
    expect(ends("2026-12-09", "2026-12-10T08:00:00Z", "America/Los_Angeles")).toBe(0);
  });

  it("holds the 60th day across a year end, either side of UTC midnight", () => {
    // Dec 31 in LA at 23:30 is Jan 1 07:30 UTC: day 60 from Dec 31 is Mar 1.
    expect(ends("2027-03-01", "2027-01-01T07:30:00Z", "America/Los_Angeles")).toBe(1);
    expect(ends("2027-03-02", "2027-01-01T07:30:00Z", "America/Los_Angeles")).toBe(0);
    expect(ends("2027-03-02", "2027-01-01T08:30:00Z", "America/Los_Angeles")).toBe(1);
  });
});

describe("a bill's findings and the report together", () => {
  it("is the nothing-wrong report for a bill with no finding", () => {
    const b = bill({ lines: [line({ amountCents: 8999 })] });
    const report = buildReport(read, findingsFor(b, undefined, "2026-12-09"));
    expect(report.state).toBe("nothing");
  });
});
