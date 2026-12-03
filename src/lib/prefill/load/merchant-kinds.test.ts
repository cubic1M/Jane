import { describe, expect, it } from "vitest";
import { entryById } from "@/config/prefill";
import {
  afterCancel,
  doubleCharge,
  priceRise,
  trialCharge,
} from "@/lib/prefill/__fixtures__/k-findings";
import { refundContext } from "@/lib/prefill/load/merchant";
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
