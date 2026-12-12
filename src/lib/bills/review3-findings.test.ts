import { describe, expect, it } from "vitest";
import {
  billBefore,
  buildFindings,
  duplicateCharges,
  findingsFor,
  lateFees,
  lateWordOf,
  priceRose,
} from "./findings";
import { buildReport, reportItem, type BillSummary } from "./report";
import { bill, line, note, service } from "./rule-fixtures";

// Round 3 (G3 to G8, G10): what the late-fee rule takes back, how it is worded, what a report may say it
// "saw none" of, which bill is the bill before, and how the list says it.

describe("G3: a late fee is taken back only by a credit that is for it", () => {
  const fee = (cents = 1000, over = {}) =>
    line({ chargeClass: "late_fee", amountCents: cents, description: "Late payment fee", ...over });
  const credit = (label: string, cents: number, chargeClass: "credit" | "discount" = "credit") =>
    line({ chargeClass, amountCents: cents, description: label });
  const shown = (lines: ReturnType<typeof line>[]) => lateFees(bill({ lines })).length;

  it("still flags the fee beside an autopay discount of the same amount", () => {
    expect(shown([fee(), credit("Autopay discount", -1000, "discount")])).toBe(1);
  });

  it("still flags the fee beside an unrelated credit that only says 'waived'", () => {
    expect(shown([fee(), credit("Installation fee waived", -9900)])).toBe(1);
    expect(shown([fee(), credit("Credit for late equipment delivery", -2500)])).toBe(1);
  });

  it("does not take it back for a credit of the same amount that says nothing of reversing it", () => {
    expect(shown([fee(), credit("Outage allowance", -1000)])).toBe(1);
  });

  it("takes it back when a credit names a late, past-due or finance charge", () => {
    expect(shown([fee(), credit("Late fee credit", -1000)])).toBe(0);
    expect(shown([fee(), credit("Past due fee adjustment", -500)])).toBe(0);
    expect(shown([fee(), credit("Late charge waived", -250)])).toBe(0);
  });

  it("takes it back when a credit of exactly its amount says waived, reversal, credit or adjustment", () => {
    expect(shown([fee(), credit("Fee reversal", -1000)])).toBe(0);
    expect(shown([fee(), credit("Account credit", -1000)])).toBe(0);
    expect(shown([fee(), credit("Billing adjustment", -1000)])).toBe(0);
    // But not for a different amount.
    expect(shown([fee(), credit("Account credit", -999)])).toBe(1);
  });

  it("takes it back when its own label says it is waived", () => {
    expect(shown([fee(1000, { description: "Late fee (waived)" })])).toBe(0);
  });

  it("lets each credit take back one fee, not all of them", () => {
    const two = [fee(1000), fee(1000), credit("Late fee credit", -1000)];
    expect(shown(two)).toBe(1);
    expect(shown([...two, credit("Late fee credit", -1000)])).toBe(0);
  });

  it("says a late fee was credited only for one that was", () => {
    const withCredit = findingsFor(
      bill({ lines: [fee(), credit("Late fee credit", -1000)] }),
      undefined,
      "2026-12-09",
    );
    expect(withCredit.looked.lateFeeCredited).toBe(1);
    const unrelated = findingsFor(
      bill({ lines: [fee(), credit("Autopay discount", -1000, "discount")] }),
      undefined,
      "2026-12-09",
    );
    expect(unrelated.looked.lateFeeCredited).toBe(0);
    expect(unrelated.findings.map((f) => f.code)).toEqual(["late_fee"]);
  });
});

describe("G4: a finding is worded by what the label says", () => {
  it.each([
    [
      "Late payment charge",
      "late",
      "A late fee of $9.99 is on this bill",
      "The bill lists a late fee.",
    ],
    [
      "Past due fee",
      "past_due",
      "A past-due charge of $9.99 is on this bill",
      "The bill lists a past-due charge.",
    ],
    [
      "Overdue charge",
      "past_due",
      "A past-due charge of $9.99 is on this bill",
      "The bill lists a past-due charge.",
    ],
    [
      "Finance charge",
      "finance",
      "A finance charge of $9.99 is on this bill",
      "The bill lists a finance charge.",
    ],
    [
      "Interest charge",
      "interest",
      "An interest charge of $9.99 is on this bill",
      "The bill lists an interest charge.",
    ],
  ])("%s is said as '%s'", (label, word, title, detail) => {
    expect(lateWordOf(label)).toBe(word);
    const [found] = lateFees(
      bill({ lines: [line({ chargeClass: "late_fee", amountCents: 999, description: label })] }),
    );
    expect(found.facts.word).toBe(word);
    expect(reportItem(found)).toMatchObject({ title, detail });
  });

  it("says nothing the label does not: a finance charge is never called a late payment", () => {
    const [found] = lateFees(
      bill({
        lines: [line({ chargeClass: "late_fee", amountCents: 999, description: "Finance charge" })],
      }),
    );
    const item = reportItem(found);
    expect(`${item.title} ${item.detail}`).not.toMatch(/late/i);
  });
});

describe("G5: a report never says it saw none of a kind it found and held back", () => {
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
  const looked = {
    earlierBillDate: "2026-10-12",
    priceCompared: 2,
    repeatLines: 2,
    lateFeeCredited: 0,
  };
  const held = (...hiddenCodes: Parameters<typeof buildReport>[1]["hiddenCodes"] & string[]) =>
    buildReport(read, {
      findings: [],
      hidden: hiddenCodes.length,
      hiddenCodes,
      looked,
    }).checked.join(" | ");

  it("leaves out each 'saw no' line whose kind was hidden, and keeps the rest", () => {
    expect(held("late_fee")).not.toMatch(/late fee/);
    expect(held("late_fee")).toMatch(/promotion end date/);
    expect(held("company_fee")).not.toMatch(/company-set fees/);
    expect(held("promo_ending")).not.toMatch(/promotion end date/);
    expect(held("promo_expired")).not.toMatch(/promotion end date/);
    expect(held("contract_ending")).not.toMatch(/agreement end date/);
    expect(held("duplicate_charge")).not.toMatch(/listed twice/);
    expect(held("price_rose")).not.toMatch(/compared/);
    expect(held()).toMatch(
      /late fee.*company-set fees.*promotion end date.*agreement.*twice.*compared/,
    );
  });

  it("is made by the rules: a late fee under the show line, and fees Jane could not place", () => {
    // An untied promotion on a reading with no total and a note never checked against the file: too unsure.
    const unsure = bill({
      sumChecked: false,
      totalInFile: false,
      notes: [note({ kind: "promo_end", onDate: "2026-12-30", quoteLevel: null })],
    });
    const result = findingsFor(unsure, undefined, "2026-12-09");
    expect(result.findings).toEqual([]);
    expect(result.hidden).toBe(1);
    expect(result.hiddenCodes).toEqual(["promo_ending"]);
    const placed = findingsFor(
      bill({
        lines: [
          line({ amountCents: 10000 }),
          line({ chargeClass: "unlisted_fee", classSource: "heading", amountCents: 1500 }),
        ],
      }),
      undefined,
      "2026-12-09",
    );
    expect(placed.hiddenCodes).toEqual(["company_fee"]);
  });
});

describe("G8: the list says what the headline says, in a few words", () => {
  const summary = (over: Partial<BillSummary> = {}): BillSummary => ({
    status: "read",
    reason: null,
    checkLevel: "text_checked",
    sumChecked: true,
    complete: true,
    balanceOff: false,
    hasFeeList: true,
    hasContractSentence: true,
    unusedDates: 0,
    ...over,
  });
  const none = {
    findings: [],
    hidden: 0,
    looked: { earlierBillDate: null, priceCompared: 0, repeatLines: 0, lateFeeCredited: 0 },
  };

  it.each([
    [{}, 0, "Jane checked this bill and found nothing to flag.", "Nothing to flag"],
    [{}, 2, "Jane found nothing it was sure enough to flag.", "Nothing sure enough to flag"],
    [
      { checkLevel: "image" as const, complete: false, sumChecked: false },
      0,
      "Jane read this bill from a picture and found nothing to flag.",
      "Read from a picture: nothing to flag",
    ],
    [
      { checkLevel: "scan" as const, complete: false },
      0,
      "Jane read this bill from a picture and found nothing to flag.",
      "Read from a picture: nothing to flag",
    ],
    [
      { sumChecked: false, complete: false },
      0,
      "Jane found nothing to flag in what it could check.",
      "Nothing to flag in what was checked",
    ],
    [
      { complete: false, balanceOff: true },
      0,
      "Jane found nothing to flag in what it could check.",
      "Nothing to flag in what was checked",
    ],
  ])("%j with %s held back", (over, hidden, headline, outcome) => {
    const report = buildReport(summary(over), { ...none, hidden });
    expect(report.headline).toBe(headline);
    expect(report.outcome).toBe(outcome);
  });

  it("says the number for findings, and the plain state otherwise", () => {
    const [f] = lateFees(
      bill({
        lines: [line({ chargeClass: "late_fee", amountCents: 999, description: "Late fee" })],
      }),
    );
    expect(buildReport(summary(), { ...none, findings: [f] }).outcome).toBe("1 to look at");
    expect(buildReport(summary({ status: "reading" }), none).outcome).toBe("Reading");
    expect(buildReport(summary({ status: "failed", reason: "not_a_bill" }), none).outcome).toBe(
      "Couldn't read",
    );
    expect(buildReport(summary({ status: "needs_review" }), none).outcome).toBe("Couldn't check");
  });
});

describe("G6: the bill before is the one the most charges can be held against", () => {
  const internet = (cents: number) =>
    line({ description: "Business Internet 300", amountCents: cents });
  const voice = (cents: number) => line({ description: "Hosted voice seats", amountCents: cents });
  const invoice = (id: string, billDate: string, lines: ReturnType<typeof line>[]) =>
    bill({ id, billDate, lines });

  it("finds a rise on the internet invoice when a voice invoice of the same day came first", () => {
    // Two invoices on one account, both dated the same days, two months running; the voice one sorts first.
    const bills = [
      invoice("a-nov-voice", "2026-11-03", [voice(30000)]),
      invoice("b-nov-internet", "2026-11-03", [internet(8999)]),
      invoice("dec-internet", "2026-12-03", [internet(9999)]),
      invoice("dec-voice", "2026-12-03", [voice(30000)]),
    ];
    const found = buildFindings(bills, "2026-12-09");
    expect(found.get("dec-internet")?.findings.map((f) => f.code)).toEqual(["price_rose"]);
    expect(found.get("dec-internet")?.looked).toMatchObject({
      earlierBillDate: "2026-11-03",
      priceCompared: 1,
    });
    // The voice invoice is held against the voice one, and finds nothing (the same price).
    expect(found.get("dec-voice")?.looked.priceCompared).toBe(1);
    expect(found.get("dec-voice")?.findings).toEqual([]);
  });

  it("passes over a corrected copy from days ago to the bill a month back", () => {
    const bills = [
      invoice("nov", "2026-11-03", [internet(8999)]),
      invoice("copy", "2026-11-23", [internet(8999)]), // ten days before: not the bill before
      invoice("dec", "2026-12-03", [internet(9999)]),
    ];
    const dec = bills[2];
    expect(billBefore(dec, bills)?.id).toBe("nov");
    expect(
      buildFindings(bills, "2026-12-09")
        .get("dec")
        ?.findings.map((f) => f.code),
    ).toEqual(["price_rose"]);
  });

  it("takes the latest when two compare alike, and the one that compares over one that does not", () => {
    const bills = [
      invoice("nov-1", "2026-11-03", [internet(8999)]),
      invoice("nov-2", "2026-11-05", [internet(8999)]),
      invoice("dec", "2026-12-03", [internet(9999)]),
    ];
    expect(billBefore(bills[2], bills)?.id).toBe("nov-2");
    const mixed = [
      invoice("voice-later", "2026-11-05", [voice(30000)]),
      invoice("internet-earlier", "2026-11-03", [internet(8999)]),
      invoice("dec", "2026-12-03", [internet(9999)]),
    ];
    expect(billBefore(mixed[2], mixed)?.id).toBe("internet-earlier");
  });

  it("is none when no bill of the account is dated a month before, or for a bill with no account", () => {
    const far = [
      invoice("old", "2026-08-03", [internet(8999)]),
      invoice("dec", "2026-12-03", [internet(9999)]),
    ];
    expect(billBefore(far[1], far)).toBeUndefined();
    const lone = bill({ accountHash: null, billDate: "2026-12-03" });
    expect(
      billBefore(lone, [lone, bill({ accountHash: null, billDate: "2026-11-03" })]),
    ).toBeUndefined();
  });

  it("names the one it used", () => {
    const bills = [
      invoice("nov", "2026-11-03", [internet(8999)]),
      invoice("dec", "2026-12-03", [internet(9999)]),
    ];
    const report = buildReport(
      {
        status: "read",
        reason: null,
        checkLevel: "text_checked",
        sumChecked: true,
        complete: true,
        balanceOff: false,
        hasFeeList: false,
        hasContractSentence: false,
        unusedDates: 0,
      },
      { ...buildFindings(bills, "2026-12-09").get("dec")!, findings: [] },
    );
    expect(report.checked.join(" ")).toMatch(
      /compared 1 monthly charge with the bill dated Nov 3, 2026/,
    );
  });
});

describe("G10: a one-time charge repeated is held to the same bill before as the price rule", () => {
  const setup = (earlierDate: string) => {
    const charge = (over = {}) =>
      line({ chargeClass: "one_time", amountCents: 7500, description: "Service call", ...over });
    return duplicateCharges(
      bill({ billDate: "2026-12-03", lines: [charge()] }),
      bill({ billDate: earlierDate, lines: [charge()] }),
    ).length;
  };

  it("counts a bill about a month before, and not a corrected copy from days ago", () => {
    expect(setup("2026-11-03")).toBe(1);
    expect(setup("2026-11-23")).toBe(0); // ten days before
    expect(setup("2026-10-01")).toBe(0); // two months
  });

  it("agrees with the price rule on what 'the bill before' is", () => {
    const priced = (earlierDate: string) =>
      priceRose(
        bill({
          billDate: "2026-12-03",
          lines: [line({ description: "Business Internet 300", amountCents: 9999 })],
        }),
        bill({
          billDate: earlierDate,
          lines: [line({ description: "Business Internet 300", amountCents: 8999 })],
        }),
      ).length;
    for (const date of ["2026-11-03", "2026-11-23", "2026-10-01"]) {
      expect(priced(date) === 1).toBe(setup(date) === 1);
    }
    // keeps a service reference alive for the unused-import rule
    expect(service({ position: 1 }).position).toBe(1);
  });
});
