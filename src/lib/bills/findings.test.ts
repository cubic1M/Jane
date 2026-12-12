import { beforeEach, describe, expect, it } from "vitest";
import {
  buildFindings,
  companyFees,
  confidence,
  contractEnding,
  duplicateCharges,
  findingsFor,
  lateFees,
  priceRose,
  promoEnding,
  promoExpired,
} from "./findings";
import { bill, line, note, resetIds, service } from "./rule-fixtures";

beforeEach(resetIds);

describe("late_fee", () => {
  it("is one finding per late fee, once, with the line it rests on", () => {
    const late = line({ chargeClass: "late_fee", amountCents: 999 });
    const b = bill({ lines: [line(), late, line({ chargeClass: "late_fee", amountCents: 500 })] });
    const found = lateFees(b);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      code: "late_fee",
      per: "once",
      amountCents: 999,
      lineIds: [late.id],
      noteIds: [],
    });
  });

  it("ignores a credit or a total", () => {
    const b = bill({
      lines: [
        line({ chargeClass: "late_fee", amountCents: -999 }),
        line({ chargeClass: "late_fee", amountCents: 999, isSubtotal: true }),
      ],
    });
    expect(lateFees(b)).toEqual([]);
  });
});

describe("company_fee", () => {
  const fee = (cents: number, over = {}) =>
    line({
      chargeClass: "company_fee",
      classSource: "label_list",
      pageRead: true,
      amountCents: cents,
      ...over,
    });
  const base = (cents: number) => line({ amountCents: cents });

  it("needs at least $5 of company-set fees", () => {
    expect(companyFees(bill({ lines: [fee(499), base(5000)] }))).toEqual([]);
    expect(companyFees(bill({ lines: [fee(500), base(5000)] }))).toHaveLength(1);
  });

  it("needs at least 3% of the charges before tax", () => {
    // 600 of 20,600 before tax is 2.9%; 600 of 20,000 is exactly 3%.
    expect(companyFees(bill({ lines: [fee(600), base(20_000)] }))).toEqual([]);
    expect(companyFees(bill({ lines: [fee(600), base(19_400)] }))).toHaveLength(1);
    expect(companyFees(bill({ lines: [fee(600), base(19_401)] }))).toEqual([]);
  });

  it("leaves taxes and pass-throughs out of the charges before tax, and out of the fees", () => {
    const tax = line({ chargeClass: "tax", amountCents: 100_000 });
    const pass = line({ chargeClass: "pass_through", amountCents: 100_000 });
    const found = companyFees(bill({ lines: [fee(1000), base(5000), tax, pass] }));
    expect(found).toHaveLength(1);
    expect(found[0].amountCents).toBe(1000);
    expect(found[0].facts.beforeTaxCents).toBe(6000);
  });

  it("adds them up and cites every one", () => {
    const [a, b2] = [fee(700), fee(900)];
    const [found] = companyFees(bill({ lines: [a, b2, base(5000)] }));
    expect(found).toMatchObject({ amountCents: 1600, per: "month", kind: "check" });
    expect(found.lineIds).toEqual([a.id, b2.id]);
    expect(found.facts).toMatchObject({ feeCount: 2 });
  });

  it("is surer when the provider's page was read than when it was a search summary", () => {
    const pct = (lines: ReturnType<typeof fee>[]) =>
      companyFees(bill({ lines: [...lines, base(5000)] }))[0].confidencePct;
    expect(pct([fee(700)])).toBe(85);
    expect(pct([fee(700, { pageRead: false })])).toBe(70);
    expect(pct([fee(700), fee(700, { pageRead: false })])).toBe(70);
  });

  it("(review 2) never comes from a heading alone", () => {
    const heading = fee(7999, { classSource: "heading", pageRead: null });
    expect(companyFees(bill({ lines: [heading, base(500)] }))).toEqual([]);
    const unlisted = fee(7999, { chargeClass: "unlisted_fee", classSource: "heading" });
    expect(companyFees(bill({ lines: [unlisted] }))).toEqual([]);
  });

  it("ignores totals and credits", () => {
    expect(
      companyFees(bill({ lines: [fee(700, { isSubtotal: true }), fee(-900), base(5000)] })),
    ).toEqual([]);
  });
});

describe("promo_ending", () => {
  const TODAY = "2026-12-09";
  it("is within 60 days from today, inclusive, and not before it", () => {
    const at = (onDate: string) => promoEnding(bill({ notes: [note({ onDate })] }), TODAY).length;
    expect(at("2026-12-08")).toBe(0);
    expect(at("2026-12-09")).toBe(1);
    expect(at("2027-02-07")).toBe(1);
    expect(at("2027-02-08")).toBe(0);
  });

  it("holds across a year end and a leap day", () => {
    const at = (onDate: string, today: string) =>
      promoEnding(bill({ notes: [note({ onDate })] }), today).length;
    expect(at("2027-02-28", "2026-12-31")).toBe(1);
    expect(at("2027-03-01", "2026-12-31")).toBe(1);
    expect(at("2027-03-02", "2026-12-31")).toBe(0);
    expect(at("2028-02-29", "2027-12-31")).toBe(1);
    expect(at("2028-03-01", "2027-12-31")).toBe(0);
    expect(at("2027-01-01", "2026-12-31")).toBe(1);
  });

  it("says what the discount is worth when the sentence is tied to its line", () => {
    const discount = line({ chargeClass: "discount", amountCents: -2000, position: 4 });
    const n = note({ onDate: "2027-01-31", linePosition: 4 });
    const [found] = promoEnding(bill({ lines: [discount], notes: [n] }), TODAY);
    expect(found).toMatchObject({
      kind: "cost_ahead",
      amountCents: 2000,
      per: "month",
      confidencePct: 85,
      lineIds: [discount.id],
      noteIds: [n.id],
      facts: { cents: 2000, date: "2027-01-31" },
    });
  });

  it("shows the date and no amount when it is not tied to a line", () => {
    const discount = line({ chargeClass: "discount", amountCents: -2000 });
    const n = note({ onDate: "2027-01-31", linePosition: null });
    const [found] = promoEnding(bill({ lines: [discount], notes: [n] }), TODAY);
    expect(found).toMatchObject({
      kind: "check",
      amountCents: 0,
      per: "none",
      confidencePct: 70,
      lineIds: [],
    });
  });

  it("does not tie a sentence to a line that is not a discount", () => {
    const charge = line({ amountCents: 2000, position: 4 });
    const [found] = promoEnding(
      bill({ lines: [charge], notes: [note({ onDate: "2027-01-31", linePosition: 4 })] }),
      TODAY,
    );
    expect(found.amountCents).toBe(0);
  });

  it("says a date once, however many times the bill says it", () => {
    const b = bill({ notes: [note({ onDate: "2027-01-31" }), note({ onDate: "2027-01-31" })] });
    expect(promoEnding(b, TODAY)).toHaveLength(1);
  });

  it("ignores other kinds of sentence and a sentence with no date", () => {
    const b = bill({
      notes: [note({ kind: "contract_end", onDate: "2027-01-31" }), note({ onDate: null })],
    });
    expect(promoEnding(b, TODAY)).toEqual([]);
  });
});

describe("promo_expired", () => {
  // The discount that went, and the sentence on the earlier bill tied to it.
  const gone = (over = {}) =>
    line({
      chargeClass: "discount",
      amountCents: -2000,
      description: "New customer discount",
      position: 7,
      ...over,
    });
  const ending = (onDate: string) => note({ onDate, linePosition: 7 });
  const earlierBill = (over = {}) =>
    bill({ billDate: "2026-10-12", lines: [gone()], notes: [ending("2026-11-01")], ...over });

  it("needs the bill before: a discount that was there and is gone, after its own stated end", () => {
    const now = bill({ billDate: "2026-11-12", lines: [line({ description: "Internet" })] });
    const [found] = promoExpired(now, earlierBill());
    expect(found).toMatchObject({
      code: "promo_expired",
      amountCents: 2000,
      per: "month",
      kind: "cost_ahead",
    });
    expect(promoExpired(now, undefined)).toEqual([]);
  });

  it("is nothing while the discount is still on the bill", () => {
    const now = bill({ billDate: "2026-11-12", lines: [gone({ position: 2 })] });
    expect(promoExpired(now, earlierBill())).toEqual([]);
  });

  it("is nothing when the promotion was not stated to end by now", () => {
    const now = bill({ billDate: "2026-11-12", lines: [] });
    expect(promoExpired(now, earlierBill({ notes: [ending("2027-03-01")] }))).toEqual([]);
    expect(promoExpired(now, earlierBill({ notes: [] }))).toEqual([]);
  });

  it("takes the end date being the bill's own day, and not the earlier bill's", () => {
    const earlier = earlierBill({ notes: [ending("2026-11-12")] });
    expect(promoExpired(bill({ billDate: "2026-11-12" }), earlier)).toHaveLength(1);
    expect(promoExpired(bill({ billDate: "2026-11-11" }), earlier)).toEqual([]);
    const sameDay = earlierBill({ notes: [ending("2026-10-12")] });
    expect(promoExpired(bill({ billDate: "2026-11-12" }), sameDay)).toEqual([]);
  });
});

describe("price_rose", () => {
  const mk = (cents: number, over = {}) =>
    line({ description: "Business Internet 300", amountCents: cents, ...over });
  const pair = (was: number, now: number, over = {}) => {
    const old = mk(was, over);
    const cur = mk(now, over);
    return [
      priceRose(
        bill({ billDate: "2026-11-12", lines: [cur] }),
        bill({ billDate: "2026-10-12", lines: [old] }),
      ),
      old,
      cur,
    ] as const;
  };

  // This bill, and the bill before it: about a month apart.
  const now = (lines: ReturnType<typeof line>[], over = {}) =>
    bill({ billDate: "2026-11-12", lines, ...over });
  const before = (lines: ReturnType<typeof line>[], over = {}) =>
    bill({ billDate: "2026-10-12", lines, ...over });

  it("needs a bill before", () => {
    expect(priceRose(now([mk(5000)]), undefined)).toEqual([]);
  });

  it("is a rise of at least $1 and at least 2%", () => {
    expect(pair(5000, 5099)[0]).toEqual([]); // 99 cents, 1.98%
    expect(pair(5000, 5100)[0]).toHaveLength(1); // $1.00, 2.0%
    expect(pair(5000, 5101)[0]).toHaveLength(1);
    expect(pair(100_000, 100_100)[0]).toEqual([]); // $1.00 but 0.1%
    expect(pair(100_000, 102_000)[0]).toHaveLength(1);
    expect(pair(100_000, 101_999)[0]).toEqual([]);
  });

  it("is nothing for a lower price or the same price", () => {
    expect(pair(5000, 4000)[0]).toEqual([]);
    expect(pair(5000, 5000)[0]).toEqual([]);
  });

  it("states the two amounts and cites both lines, one on each bill", () => {
    const [[found], old, cur] = pair(8999, 9999);
    expect(found).toMatchObject({
      code: "price_rose",
      amountCents: 1000,
      per: "month",
      confidencePct: 90,
      lineIds: [cur.id, old.id],
      facts: { fromCents: 8999, toCents: 9999, earlierBillDate: "2026-10-12" },
    });
  });

  it("does not match a changed label, and does not guess between two like lines", () => {
    const current = now([mk(6000)]);
    expect(
      priceRose(current, before([mk(5000, { description: "Business Internet 500" })])),
    ).toHaveLength(0);
    expect(priceRose(current, before([mk(5000)]))).toHaveLength(1);
    expect(priceRose(current, before([mk(5000), mk(5000)]))).toEqual([]);
    expect(priceRose(now([mk(6000), mk(6000)]), before([mk(5000)]))).toEqual([]);
  });

  it("does not compare a part month with a whole one", () => {
    const part = mk(2000, { periodStart: "2026-10-20", periodEnd: "2026-11-11" });
    const whole = mk(5000, { periodStart: "2026-11-12", periodEnd: "2026-12-11" });
    expect(priceRose(now([whole]), before([part]))).toEqual([]);
    expect(priceRose(now([part]), before([whole]))).toEqual([]);
  });

  it("only looks at recurring and equipment charges", () => {
    const one = (c: number) => mk(c, { chargeClass: "one_time" });
    expect(priceRose(now([one(9000)]), before([one(5000)]))).toEqual([]);
    const rent = (c: number) => mk(c, { chargeClass: "equipment" });
    expect(priceRose(now([rent(1600)]), before([rent(1400)]))).toHaveLength(1);
  });
});

describe("duplicate_charge on one bill", () => {
  // Two lines tied to service 2, which is not a count of seats or lines.
  const tied = (over = {}) =>
    line({ description: "Static address", amountCents: 1500, servicePosition: 2, ...over });
  const with2 = (lines: ReturnType<typeof line>[]) =>
    bill({ services: [service({ position: 2 })], lines });

  it("is nothing for identical lines with no service link", () => {
    const loose = () => tied({ servicePosition: null });
    expect(duplicateCharges(with2([loose(), loose()]), undefined)).toEqual([]);
  });

  it("is nothing for identical lines on two services (the same charge on two sites)", () => {
    const b = bill({
      services: [service({ position: 1 }), service({ position: 2 })],
      lines: [tied({ servicePosition: 1 }), tied()],
    });
    expect(duplicateCharges(b, undefined)).toEqual([]);
  });

  it("is a finding for two identical lines tied to the same service", () => {
    const [a, c] = [tied(), tied()];
    const [found] = duplicateCharges(with2([a, c]), undefined);
    expect(found).toMatchObject({
      code: "duplicate_charge",
      amountCents: 1500,
      per: "once",
      confidencePct: 65,
      lineIds: [a.id, c.id],
    });
  });

  it("counts the extra ones: three lines is two too many", () => {
    expect(duplicateCharges(with2([tied(), tied(), tied()]), undefined)[0]).toMatchObject({
      amountCents: 3000,
      facts: { count: 3 },
    });
  });

  it("needs the same label, amount and period", () => {
    const second = (over: object) => duplicateCharges(with2([tied(), tied(over)]), undefined);
    expect(second({ description: "Static address plus" })).toEqual([]);
    expect(second({ amountCents: 1501 })).toEqual([]);
    expect(second({ periodStart: "2026-10-01", periodEnd: "2026-10-31" })).toEqual([]);
  });

  it("is at least $5", () => {
    const pair = (amountCents: number) =>
      duplicateCharges(with2([tied({ amountCents }), tied({ amountCents })]), undefined);
    expect(pair(499)).toEqual([]);
    expect(pair(500)).toHaveLength(1);
  });

  it("leaves taxes, credits, discounts, unplaced fees and totals out", () => {
    for (const chargeClass of [
      "tax",
      "pass_through",
      "credit",
      "discount",
      "payment",
      "unlisted_fee",
    ] as const) {
      const b = with2([tied({ chargeClass }), tied({ chargeClass })]);
      expect(duplicateCharges(b, undefined), chargeClass).toEqual([]);
    }
    expect(duplicateCharges(with2([tied(), tied({ isSubtotal: true })]), undefined)).toEqual([]);
  });
});

describe("duplicate_charge across bills", () => {
  const visit = (over = {}) =>
    line({ description: "Service call", chargeClass: "one_time", amountCents: 14_900, ...over });

  it("is the same one-time charge on the bill just before, within 45 days", () => {
    const earlier = bill({ billDate: "2026-10-12", lines: [visit()] });
    const [found] = duplicateCharges(bill({ billDate: "2026-11-12", lines: [visit()] }), earlier);
    expect(found).toMatchObject({
      amountCents: 14_900,
      confidencePct: 70,
      facts: { earlierBillDate: "2026-10-12" },
    });
    expect(found.lineIds).toHaveLength(2);
  });

  it("is nothing 46 days on, or for a charge that is not one-time, or a different amount", () => {
    const earlier = bill({ billDate: "2026-09-28", lines: [visit()] });
    expect(
      duplicateCharges(bill({ billDate: "2026-11-12", lines: [visit()] }), earlier),
    ).toHaveLength(1);
    expect(
      duplicateCharges(
        bill({ billDate: "2026-11-12", lines: [visit()] }),
        bill({ billDate: "2026-09-27", lines: [visit()] }),
      ),
    ).toEqual([]);
    const rec = (c = 14_900) => visit({ chargeClass: "recurring", amountCents: c });
    expect(
      duplicateCharges(
        bill({ billDate: "2026-11-12", lines: [rec()] }),
        bill({ billDate: "2026-10-12", lines: [rec()] }),
      ),
    ).toEqual([]);
    expect(
      duplicateCharges(
        bill({ billDate: "2026-11-12", lines: [visit()] }),
        bill({ billDate: "2026-10-12", lines: [visit({ amountCents: 15_000 })] }),
      ),
    ).toEqual([]);
  });
});

describe("contract_ending", () => {
  const ends = (onDate: string | null, today = "2026-12-09") =>
    contractEnding(bill({ notes: [note({ kind: "contract_end", onDate })] }), today);

  it("is within 90 days from today, inclusive, from a sentence that prints the date", () => {
    expect(ends("2026-12-08")).toHaveLength(0);
    expect(ends("2026-12-09")).toHaveLength(1);
    expect(ends("2027-03-09")).toHaveLength(1);
    expect(ends("2027-03-10")).toHaveLength(0);
    expect(ends(null)).toHaveLength(0);
  });

  it("says a date once, cites the sentence, and has no amount", () => {
    const n = note({ kind: "contract_end", onDate: "2027-02-01" });
    const again = note({ kind: "contract_end", onDate: "2027-02-01" });
    const found = contractEnding(bill({ notes: [n, again] }), "2026-12-09");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      amountCents: 0,
      per: "none",
      kind: "check",
      noteIds: [n.id, again.id],
    });
  });

  it("holds across a year end", () => {
    expect(ends("2027-03-31", "2026-12-31")).toHaveLength(1);
    expect(ends("2027-04-01", "2026-12-31")).toHaveLength(0);
  });
});

describe("how sure", () => {
  const ev = (
    quoteLevel: "row" | "page" | null,
    checkLevel: "text_checked" | "scan" | "image" = "text_checked",
  ) => ({ quoteLevel, checkLevel });

  it("is the rule's own value when everything was checked on its row", () => {
    expect(confidence(90, bill(), [ev("row")])).toBe(90);
  });

  it("takes 15 off for no stated total, 5 for a page-only quote, 15 for text never checked", () => {
    expect(confidence(90, bill({ sumChecked: false }), [ev("row")])).toBe(75);
    expect(confidence(90, bill(), [ev("page")])).toBe(85);
    expect(confidence(90, bill(), [ev("row"), ev("page")])).toBe(85);
    expect(confidence(90, bill(), [ev(null)])).toBe(75);
    expect(confidence(90, bill({ sumChecked: false }), [ev("page")])).toBe(70);
  });

  it("is never above 70 for a scan or a picture, or when the evidence came from one", () => {
    expect(confidence(90, bill({ checkLevel: "scan" }), [ev(null, "scan")])).toBe(70);
    expect(confidence(90, bill({ checkLevel: "image" }), [ev(null, "image")])).toBe(70);
    expect(confidence(90, bill(), [ev("row"), ev(null, "image")])).toBe(70);
    expect(confidence(60, bill({ checkLevel: "image" }), [])).toBe(60);
  });

  it("is never below 30", () => {
    expect(confidence(40, bill({ sumChecked: false }), [ev(null), ev("page")])).toBe(30);
  });
});

describe("a bill's findings", () => {
  const TODAY = "2026-12-09";

  it("shows only what is 50% sure or more, most sure first, and counts what it could not tell", () => {
    const b = bill({
      services: [service({ position: 2 })],
      lines: [
        line({ chargeClass: "late_fee", amountCents: 999 }),
        line({ chargeClass: "unlisted_fee", classSource: "heading", amountCents: 900 }),
        line({ amountCents: 5000 }),
        line({ description: "Same thing", amountCents: 600, servicePosition: 2 }),
        line({ description: "Same thing", amountCents: 600, servicePosition: 2 }),
      ],
    });
    const result = findingsFor(b, undefined, TODAY);
    expect(result.findings.map((f) => f.code)).toEqual(["late_fee", "duplicate_charge"]);
    expect(result.findings.map((f) => f.confidencePct)).toEqual([90, 65]);
    // The fee under a heading is something Jane could not place.
    expect(result.hidden).toBe(1);
  });

  it("makes none from a reading that was not fully checked", () => {
    for (const status of ["needs_review", "failed", "uploaded", "reading"] as const) {
      const b = bill({ status, lines: [line({ chargeClass: "late_fee", amountCents: 999 })] });
      expect(findingsFor(b, undefined, TODAY)).toMatchObject({ findings: [], hidden: 0 });
    }
  });

  it("says nothing for a clean bill", () => {
    expect(
      findingsFor(bill({ lines: [line({ amountCents: 8999 })] }), undefined, TODAY),
    ).toMatchObject({ findings: [], hidden: 0 });
  });
});

describe("a set of bills", () => {
  const TODAY = "2026-12-09";
  const internet = (cents: number) =>
    line({ description: "Business Internet 300", amountCents: cents });

  it("holds each bill against the latest earlier one of its own account", () => {
    const [oct, nov, dec] = [
      bill({ id: "oct", billDate: "2026-10-12", lines: [internet(5000)] }),
      bill({ id: "nov", billDate: "2026-11-12", lines: [internet(5000)] }),
      bill({ id: "dec", billDate: "2026-12-12", lines: [internet(6000)] }),
    ];
    const result = buildFindings([dec, oct, nov], TODAY);
    expect(result.get("oct")?.findings).toEqual([]);
    expect(result.get("nov")?.findings).toEqual([]);
    expect(result.get("dec")?.findings.map((f) => f.code)).toEqual(["price_rose"]);
    expect(result.get("dec")?.findings[0].facts.earlierBillDate).toBe("2026-11-12");
  });

  it("never compares two accounts, or a bill with no account, or a reading that needs review", () => {
    const old = bill({
      id: "old",
      billDate: "2026-10-12",
      accountHash: "h1:legacy:bbbb",
      lines: [internet(5000)],
    });
    const now = bill({ id: "now", billDate: "2026-11-12", lines: [internet(6000)] });
    expect(buildFindings([old, now], TODAY).get("now")?.findings).toEqual([]);
    const noAccount = [
      bill({ id: "a", billDate: "2026-10-12", accountHash: null, lines: [internet(5000)] }),
      bill({ id: "b", billDate: "2026-11-12", accountHash: null, lines: [internet(6000)] }),
    ];
    expect(buildFindings(noAccount, TODAY).get("b")?.findings).toEqual([]);
    const review = [
      bill({ id: "a", billDate: "2026-10-12", status: "needs_review", lines: [internet(5000)] }),
      bill({ id: "b", billDate: "2026-11-12", lines: [internet(6000)] }),
    ];
    expect(buildFindings(review, TODAY).get("b")?.findings).toEqual([]);
  });

  it("never takes a bill with the same date as its own earlier bill", () => {
    const [a, b] = [
      bill({ id: "a", billDate: "2026-11-12", lines: [internet(5000)] }),
      bill({ id: "b", billDate: "2026-11-12", lines: [internet(6000)] }),
    ];
    const result = buildFindings([a, b], TODAY);
    expect(result.get("a")?.findings).toEqual([]);
    expect(result.get("b")?.findings).toEqual([]);
  });

  it("is the same whichever order the bills come in", () => {
    const set = () => [
      bill({ id: "a", billDate: "2026-10-12", lines: [internet(5000)] }),
      bill({ id: "b", billDate: "2026-11-12", lines: [internet(6000)] }),
    ];
    resetIds();
    const one = buildFindings(set(), TODAY)
      .get("b")
      ?.findings.map((f) => f.code);
    resetIds();
    const two = buildFindings(set().reverse(), TODAY)
      .get("b")
      ?.findings.map((f) => f.code);
    expect(one).toEqual(two);
  });
});
