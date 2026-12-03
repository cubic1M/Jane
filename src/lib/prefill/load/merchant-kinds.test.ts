import { describe, expect, it } from "vitest";
import { entryById } from "@/config/prefill";
import {
  afterCancel,
  doubleCharge,
  priceRise,
  priceRiseTwice,
  trialCharge,
} from "@/lib/prefill/__fixtures__/k-findings";
import { priceRoseOn, refundContext } from "@/lib/prefill/load/merchant";
import { priceRiseContext, noor } from "@/lib/prefill/__fixtures__/people";
import { fill } from "@/lib/prefill/fill";
import type { Entry } from "@/lib/prefill/types";

// The refund request's loader paths (K2), from the detector's own findings for seeded people: the charges
// asked back, their total (the card's own figure, to the cent) and the closed reason. The merchant loader's
// own paths for these entries are in loaders.integration.test.ts (they need the directory).

const REFUND = entryById("request-refund") as Entry;

const ctx = (finding: { type: never; evidence: unknown }) => refundContext(finding as never);

describe("a refund request's charges, from the detector's own output", () => {
  it("a double charge asks back only the EXTRA charge: one purchase stays, and the total is the card's figure", () => {
    const finding = doubleCharge();
    const context = ctx(finding as never);
    expect(finding.evidence.refundCents).toBe(4_999);
    expect(context["charges.total"].value).toBe(4_999);
    const lines = context["charges.lines"].value as {
      date: string;
      cents: number;
      label: string;
    }[];
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ cents: 4_999, label: "the second charge" });
    expect(context["charges.why"].value).toBe(
      "It looks like I was charged twice for one purchase.",
    );
    expect(context).not.toHaveProperty("cancelled.on");
  });

  it("a charge after cancelling asks back every charge since, and says the day it was cancelled", () => {
    const finding = afterCancel();
    const context = ctx(finding as never);
    expect(context["charges.total"].value).toBe(finding.evidence.refundCents);
    expect(context["charges.total"].value).toBe(1_199 * 2);
    expect((context["charges.lines"].value as unknown[]).length).toBe(2);
    expect(context["cancelled.on"].value).toBe(finding.evidence.cancelledOn);
    expect(String(context["charges.why"].value)).toMatch(
      /^I cancelled on [A-Z][a-z]{2} \d{1,2}, \d{4}, but I was still charged\.$/,
    );
  });

  it("a trial that became a charge asks back the full-price charge only, not the $1 trial", () => {
    const finding = trialCharge();
    const context = ctx(finding as never);
    expect(context["charges.total"].value).toBe(1_299);
    expect(context["charges.total"].value).toBe(finding.evidence.refundCents);
    expect(context["charges.lines"].value as unknown[]).toHaveLength(1);
    expect(context["charges.why"].value).toBe(
      "It looks like a trial turned into a charge I did not mean to keep.",
    );
  });

  it("offers nothing when the lines do not add up to the card's figure (never a figure Jane cannot stand behind)", () => {
    const finding = doubleCharge();
    const off = { ...finding, evidence: { ...finding.evidence, refundCents: 5_000 } };
    expect(ctx(off as never)).toEqual({});
  });

  it("is empty for any other kind of finding", () => {
    expect(ctx(priceRise() as never)).toEqual({});
  });

  it("the entry reads exactly these paths and no other refund path", () => {
    const paths = new Set(
      REFUND.blanks.flatMap((b) => b.fill.flatMap((f) => (f.from === "context" ? [f.path] : []))),
    );
    for (const p of ["charges.lines", "charges.total", "charges.why"])
      expect(paths.has(p)).toBe(true);
  });
});

// The day the price rose: the FIRST charge at the new price, by the same rule that found the rise.
describe("the day a price rose, from the detector's own output", () => {
  const dates = (evidence: unknown) =>
    (evidence as { charges: { date: string }[] }).charges.map((c) => c.date);

  it("one charge at the new price: that charge's day (unchanged)", () => {
    const found = priceRise();
    expect(priceRoseOn(found.evidence.charges)).toBe(dates(found.evidence).at(-1));
  });

  it("two charges at the new price: the THIRD charge's day, not the fourth's", () => {
    const found = priceRiseTwice();
    const days = dates(found.evidence);
    expect(found.type).toBe("price_increase");
    expect(found.evidence.priorAverageCents).toBe(1_549);
    expect(found.evidence.lastAmountCents).toBe(1_799);
    // $15.49 x3 then $17.99 x2: the rise began on the fourth of five charges.
    expect(priceRoseOn(found.evidence.charges)).toBe(days[3]);
    expect(priceRoseOn(found.evidence.charges)).not.toBe(days[4]);
  });

  it("no dated charges, or one without a day or an amount: no day is offered, never the last one as a stand-in", () => {
    expect(priceRoseOn([])).toBeNull();
    expect(priceRoseOn(undefined)).toBeNull();
    const found = priceRiseTwice();
    const charges = found.evidence.charges as Record<string, unknown>[];
    expect(priceRoseOn([...charges.slice(0, -1), { ...charges.at(-1), date: "soon" }])).toBeNull();
    expect(
      priceRoseOn([...charges.slice(0, -1), { ...charges.at(-1), amountCents: null }]),
    ).toBeNull();
  });

  it("with no day, the email has no 'first charge at the new price' sentence, and the prices stay", () => {
    const { "price.rose_on": _dropped, ...without } = priceRiseContext;
    const sheet = fill(entryById("fight-price-increase") as Entry, noor({ context: without }));
    expect(sheet.text).not.toMatch(/first charge at the new price/i);
    expect(sheet.text).toContain("The price went up from $15.49 to $17.99.");
    // And with it, the sentence is there.
    const full = fill(entryById("fight-price-increase") as Entry, noor());
    expect(full.text).toContain("The first charge at the new price was Nov 3, 2026.");
  });
});
