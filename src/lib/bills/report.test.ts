import { describe, expect, it } from "vitest";
import { checkGuardrails } from "@/lib/guardrails";
import { localTime } from "@/lib/jane-agent/quiet-hours";
import { FINDING_CODES, type FindingCode } from "@/config/bills";
import { findingsFor, promoEnding, type Finding } from "./findings";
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
  hasEarlier: true,
  hasContractDate: true,
};

describe("the report", () => {
  it("says plainly that nothing is wrong, and what it looked at", () => {
    const report = buildReport(read, { findings: [], hidden: 0 });
    expect(report).toMatchObject({
      state: "nothing",
      headline: "Jane checked this bill and found nothing to flag.",
      items: [],
      hidden: 0,
    });
    expect(report.checked).toContain("The lines add up to the charges the bill states.");
    expect(report.checked).toContain("No monthly charge higher than on the bill before.");
    expect(report.notChecked).toEqual([]);
  });

  it("says what it could not look at, and why", () => {
    const report = buildReport(
      {
        ...read,
        checkLevel: "image",
        sumChecked: false,
        hasEarlier: false,
        hasContractDate: false,
      },
      { findings: [], hidden: 2 },
    );
    expect(report.notChecked).toEqual([
      "The file is a picture or a scan, so the lines could not be checked against it. Nothing below is more than 70% sure.",
      "The bill states no total to hold the lines against, so a missed line can't be ruled out.",
      "Price changes and ended discounts need an earlier bill from the same account.",
      "The bill shows no end date for an agreement, so that could not be checked.",
      "2 possible findings were left out: less than 50% sure.",
    ]);
    expect(report.checked).not.toContain("No monthly charge higher than on the bill before.");
  });

  it("lists findings with their percent, in the order given", () => {
    const found = [
      finding("late_fee", 999, { per: "once", confidencePct: 90 }),
      finding("company_fee", 1527, { confidencePct: 50 }),
    ];
    const report = buildReport(read, { findings: found, hidden: 1 });
    expect(report.state).toBe("findings");
    expect(report.headline).toBe("2 things on this bill may be worth a look.");
    expect(report.items.map((i) => [i.code, i.confidencePct])).toEqual([
      ["late_fee", 90],
      ["company_fee", 50],
    ]);
    expect(buildReport(read, { findings: [found[0]], hidden: 0 }).headline).toBe(
      "1 thing on this bill may be worth a look.",
    );
  });

  it("makes no findings from a reading that could not be checked, and says why", () => {
    for (const reason of Object.keys(REASON_TEXT)) {
      const report = buildReport(
        { ...read, status: "needs_review", reason },
        { findings: [finding("late_fee", 999)], hidden: 0 },
      );
      expect(report.state).toBe("needs_review");
      expect(report.items).toEqual([]);
      expect(report.notChecked).toEqual([REASON_TEXT[reason]]);
    }
    const unknown = buildReport(
      { ...read, status: "needs_review", reason: "mystery" },
      { findings: [], hidden: 0 },
    );
    expect(unknown.notChecked).toEqual(["Jane could not use this reading."]);
  });

  it("says a failed or a waiting bill plainly", () => {
    expect(
      buildReport({ ...read, status: "failed", reason: "not_a_bill" }, { findings: [], hidden: 0 }),
    ).toMatchObject({
      state: "failed",
      headline: "This does not look like a phone or internet bill.",
    });
    for (const status of ["uploaded", "reading"] as const) {
      expect(buildReport({ ...read, status }, { findings: [], hidden: 0 })).toMatchObject({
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
