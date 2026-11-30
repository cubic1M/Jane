import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NO_INCOME, estimateTaxes, type EstimateInput } from "@/planning/tax-estimate";
import type { TaxEstimateView } from "@/lib/tax-estimate";

vi.mock("@/app/taxes/ladder-actions", () => ({
  ladderFixAction: async () => null,
  ladderUndoAction: async () => null,
}));

import { LadderSection } from "./ladder";

const $ = (d: number) => Math.round(d * 100);

const input: EstimateInput = {
  year: 2026,
  filingStatus: "single",
  childrenUnder17: 0,
  otherDependants: 0,
  state: null,
  income: { ...NO_INCOME, wagesCents: $(85_632), socialSecurityWagesCents: $(85_632) },
  studentLoanInterestCents: 0,
  mortgageInterestCents: 0,
  charityCents: 0,
  medicalCents: 0,
  otherStateLocalTaxCents: 0,
  federalWithheldCents: $(13_573.68),
  federalEstimatedPaidCents: 0,
  stateWithheldCents: 0,
  stateEstimatedPaidCents: 0,
};

const view = (corrections: unknown[] = []) =>
  ({
    year: 2026,
    estimate: estimateTaxes(input),
    input,
    withholdingKnown: true,
    paychecks: { count: 20, perYear: 26, left: 6, last: null, withheldPerPaycheckCents: 0 },
    corrections,
    soFar: { payers: [{ key: "acme", label: "ACME CORP", cents: $(60_000) }] },
  }) as unknown as TaxEstimateView;

describe("the ladder section", () => {
  const html = renderToStaticMarkup(<LadderSection view={view()} />);

  it("is a list of lines in the order a person reads the calculation", () => {
    const order = [
      "What came in",
      "Comes off first",
      "Adjusted income",
      "Deductions",
      "What is taxed",
      "Income tax",
      "Other taxes",
      "Credits",
      "Total federal tax",
      "Already paid",
      "Coming back",
    ];
    let at = -1;
    for (const label of order) {
      const next = html.indexOf(label);
      expect(next, label).toBeGreaterThan(at);
      at = next;
    }
  });

  it("opens each line in place and says this is wrong where it can be", () => {
    expect(html.match(/<details/g)!.length).toBeGreaterThanOrEqual(11);
    expect(html).toContain("This is wrong");
    expect(html).toContain("ACME CORP");
    expect(html).toContain("Not income");
    expect(html).toContain("26 a year");
  });

  it("shows an earlier correction with its undo", () => {
    const out = renderToStaticMarkup(
      <LadderSection
        view={view([
          {
            id: "c1",
            kind: "not_income",
            payerKey: "x",
            label: "Old pay",
            cents: null,
            paidTo: null,
          },
        ])}
      />,
    );
    expect(out).toContain("Old pay: not income");
    expect(out).toContain("Undo");
  });

  it("offers the income kind that is missing, and the withholding form when it is zero", () => {
    const zeroWithheld = { ...input, federalWithheldCents: 0 };
    const v = {
      ...view(),
      input: zeroWithheld,
      estimate: estimateTaxes(zeroWithheld),
    } as unknown as TaxEstimateView;
    const out = renderToStaticMarkup(<LadderSection view={v} />);
    // Pay is there; self-employment income is not, so it can be added from the line.
    expect(out).toContain("Some self-employment income is missing");
    expect(out).not.toContain("Some pay is missing");
    expect(out).toContain("Tax withheld so far is");
  });
});
