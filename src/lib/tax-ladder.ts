import { FILING_STATUSES } from "@/config/tax";
import { formatWholeDollars } from "@/lib/money";
import { federalParams, type Cited } from "@/config/tax-params";
import type { TaxEstimateView } from "@/lib/tax-estimate";
import type { TaxCorrectionRow } from "@/planning/tax-corrections";

// The estimate as a short ladder (Tax T24, the founder's "how it is calculated"): what came in, what
// comes off, what is taxed, the tax, credits, what was already paid, what is owed or coming back.
// Pure: it only rearranges the estimator's own numbers (view.estimate, view.input), so nothing here is
// worked out a second time. Every row's items add up to the row (src/lib/tax-ladder.test.ts) and the
// rows add up to the result, to the cent.

export type LadderSource = {
  // The tax year of the figure and the web address it was read at (src/config/tax-params).
  year: number;
  url: string;
  where: string;
  checkedOn: string;
};

// What a person can say is wrong about a row, each saved through the existing corrections
// (src/lib/tax-corrections.ts).
export type LadderFix = "income_amount" | "deduction" | "paid" | "withheld";

export type LadderItem = {
  key: string;
  label: string;
  // Always in the row's direction: a positive number inside a "comes off" row takes that much off.
  cents: number;
  // One short line of what is behind it: the paychecks, the answer, the IRS figure.
  note?: string;
  source?: LadderSource;
  // Set on an item whose amount the person can say is different.
  fix?: LadderFix;
};

export type LadderRowId =
  | "income"
  | "adjustments"
  | "agi"
  | "deductions"
  | "taxable"
  | "tax"
  | "other_taxes"
  | "credits"
  | "total_tax"
  | "paid"
  | "result";

export type LadderRow = {
  id: LadderRowId;
  label: string;
  // What the row is: a step that adds or takes off, or a subtotal the steps above lead to.
  kind: "add" | "less" | "subtotal";
  cents: number;
  items: LadderItem[];
  source?: LadderSource;
  // What the person may say about the row as a whole.
  fixes: LadderFix[];
};

export type Ladder = {
  year: number;
  rows: LadderRow[];
  // Positive: coming back. Negative: owed. Null when what was withheld can't be seen.
  resultCents: number | null;
  withholdingKnown: boolean;
};

const sourceOf = (year: number, cited: Cited<unknown>): LadderSource => ({
  year,
  url: cited.source,
  where: cited.where,
  checkedOn: cited.checkedOn,
});

const item = (key: string, label: string, cents: number, extra: Partial<LadderItem> = {}) =>
  ({ key, label, cents, ...extra }) satisfies LadderItem;

// Items with nothing in them are not shown.
const nonZero = (items: LadderItem[]) => items.filter((i) => i.cents !== 0);

export function buildLadder(view: TaxEstimateView): Ladder {
  const e = view.estimate;
  const inc = view.input.income;
  const year = e.year;
  const P = federalParams(year);

  // Income, kind by kind. The gains line is what the estimator counted after the capital loss limit.
  const othersIncome =
    inc.wagesCents +
    inc.selfEmploymentCents +
    inc.interestCents +
    inc.dividendsCents +
    inc.rentalCents +
    inc.retirementCents +
    inc.unemploymentCents +
    (inc.otherCents ?? 0);
  const gains = e.totalIncomeCents - e.socialSecurityTaxableCents - othersIncome;
  const paycheckNote =
    view.paychecks.count > 0
      ? `${view.paychecks.count} paycheck${view.paychecks.count === 1 ? "" : "s"} so far${
          view.paychecks.perYear ? `, ${view.paychecks.perYear} a year` : ""
        }; counted to the end of ${year}.`
      : undefined;
  const incomeItems = nonZero([
    item("wages", "Pay from a job", inc.wagesCents, { note: paycheckNote, fix: "income_amount" }),
    item("self_employment", "Self-employment, after costs", inc.selfEmploymentCents, {
      fix: "income_amount",
    }),
    item("interest", "Interest", inc.interestCents),
    item("dividends", "Dividends", inc.dividendsCents),
    item("gains", "Investment gains", gains, {
      note: "After the yearly limit on losses.",
    }),
    item("rental", "Rental income", inc.rentalCents),
    item("retirement", "Retirement withdrawals", inc.retirementCents),
    item("unemployment", "Unemployment", inc.unemploymentCents),
    item("other", "Other income", inc.otherCents ?? 0),
    item("social_security", "Social Security counted", e.socialSecurityTaxableCents, {
      note: "Only the part your other income makes taxable.",
    }),
  ]);

  const otherAdjustments = view.input.otherAdjustmentsCents ?? 0;
  const adjustmentItems = nonZero([
    item("half_se", "Half of self-employment tax", e.adjustments.halfSelfEmploymentTaxCents),
    item("student_loan", "Student loan interest", e.adjustments.studentLoanInterestCents),
    item("told_deduction", "Deductions you told Jane about", otherAdjustments),
  ]);
  const adjustments = e.totalIncomeCents - e.agiCents;

  // What comes off to reach taxable income. Deductions larger than the income count as nothing more.
  const deductions = e.agiCents - e.taxableCents;
  const std = sourceOf(year, P.standardDeduction);
  const dedItems: LadderItem[] =
    e.deduction.kind === "itemized"
      ? [
          item("itemized", "Itemized deductions", e.deduction.itemizedCents, {
            note: "Bigger than the standard deduction.",
          }),
        ]
      : [
          item(
            "standard",
            `Standard deduction (${FILING_STATUSES[e.filingStatus].toLowerCase()})`,
            e.deduction.standardCents,
            { source: std },
          ),
        ];
  dedItems.push(item("gifts", "Cash gifts to charity", e.deduction.nonItemizerCharityCents));
  dedItems.push(item("qbi", "Qualified business income deduction", e.qbiCents));
  const dedShown = dedItems.reduce((s, i) => s + i.cents, 0);
  dedItems.push(
    item(
      "beyond",
      "Deductions larger than your income count as nothing more",
      deductions - dedShown,
      {
        note: "Taxable income does not go below $0.",
      },
    ),
  );

  const taxBrackets = sourceOf(year, P.brackets);
  const taxItems = nonZero([
    item(
      "income_tax",
      `Income tax at ${FILING_STATUSES[e.filingStatus].toLowerCase()} rates`,
      e.incomeTaxCents,
      {
        note: `Your top rate: ${Math.round(e.marginalRate * 100)}%.`,
        source: taxBrackets,
      },
    ),
    item("amt", "Alternative minimum tax", e.amtCents),
  ]);
  const tax = e.incomeTaxCents + e.amtCents;
  const otherTaxItems = nonZero([
    item("se_tax", "Self-employment tax", e.selfEmploymentTaxCents, {
      source: sourceOf(year, P.selfEmployment),
    }),
    item("add_medicare", "Additional Medicare tax", e.additionalMedicareCents),
    item("niit", "Tax on investment income", e.netInvestmentIncomeTaxCents),
  ]);
  const otherTaxes =
    e.selfEmploymentTaxCents + e.additionalMedicareCents + e.netInvestmentIncomeTaxCents;

  const credits = tax + otherTaxes - e.totalTaxCents;
  const ruleItems = (e.ruleCredits?.applied ?? []).map((a) =>
    item(`rule:${a.ruleId}`, a.label, a.nonrefundableUsedCents + a.refundableCents),
  );
  const named = [
    item("ctc", "Child tax credit", e.credits.childTaxCreditCents, {
      source: sourceOf(year, P.ctc),
    }),
    item("odc", "Credit for other dependants", e.credits.otherDependantCreditCents, {
      source: sourceOf(year, P.ctc),
    }),
    item("actc", "Child tax credit paid back as a refund", e.credits.additionalChildTaxCreditCents),
    item("eitc", "Earned income credit", e.credits.earnedIncomeCreditCents, {
      source: sourceOf(year, P.eitc),
    }),
    ...ruleItems,
  ];
  const creditItems = nonZero([
    ...named,
    item(
      "other_credits",
      "Other credits Jane worked out",
      credits - named.reduce((s, i) => s + i.cents, 0),
    ),
  ]);

  const rows: LadderRow[] = [
    {
      id: "income",
      label: "What came in",
      kind: "add",
      cents: e.totalIncomeCents,
      items: incomeItems,
      fixes: ["income_amount"],
    },
    {
      id: "adjustments",
      label: "Comes off first",
      kind: "less",
      cents: adjustments,
      items: adjustmentItems,
      fixes: ["deduction"],
    },
    {
      id: "agi",
      label: "Adjusted income",
      kind: "subtotal",
      cents: e.agiCents,
      items: [],
      fixes: [],
    },
    {
      id: "deductions",
      label: "Deductions",
      kind: "less",
      cents: deductions,
      items: nonZero(dedItems),
      source: std,
      fixes: ["deduction"],
    },
    {
      id: "taxable",
      label: "What is taxed",
      kind: "subtotal",
      cents: e.taxableCents,
      items: [],
      fixes: [],
    },
    {
      id: "tax",
      label: "Income tax",
      kind: "add",
      cents: tax,
      items: taxItems,
      source: taxBrackets,
      fixes: [],
    },
    {
      id: "other_taxes",
      label: "Other taxes",
      kind: "add",
      cents: otherTaxes,
      items: otherTaxItems,
      fixes: [],
    },
    {
      id: "credits",
      label: "Credits",
      kind: "less",
      cents: credits,
      items: creditItems,
      fixes: [],
    },
    {
      id: "total_tax",
      label: "Total federal tax",
      kind: "subtotal",
      cents: e.totalTaxCents,
      items: [],
      fixes: [],
    },
  ];
  if (view.withholdingKnown) {
    rows.push({
      id: "paid",
      label: "Already paid",
      kind: "less",
      cents: e.paidCents,
      items: nonZero([
        item("withheld", "Withheld from pay", view.input.federalWithheldCents, { fix: "withheld" }),
        item("estimated", "Payments you made", view.input.federalEstimatedPaidCents, {
          fix: "paid",
        }),
      ]),
      fixes: ["withheld", "paid"],
    });
    rows.push({
      id: "result",
      label: e.refundCents >= 0 ? "Coming back" : "Owed",
      kind: "subtotal",
      cents: Math.abs(e.refundCents),
      items: [],
      fixes: [],
    });
  }
  return {
    year,
    rows,
    resultCents: view.withholdingKnown ? e.refundCents : null,
    withholdingKnown: view.withholdingKnown,
  };
}

// A short sentence for what a correction did to the result, for the before and after.
export type Snapshot = { totalTaxCents: number; refundCents: number; withholdingKnown: boolean };

export const snapshotOf = (view: TaxEstimateView): Snapshot => ({
  totalTaxCents: view.estimate.totalTaxCents,
  refundCents: view.estimate.refundCents,
  withholdingKnown: view.withholdingKnown,
});

// What the person pointed out that bears on a row (for "Undo" under it).
export const correctionsFor = (
  rows: readonly TaxCorrectionRow[],
  row: LadderRowId,
): TaxCorrectionRow[] => {
  const kinds: Partial<Record<LadderRowId, string[]>> = {
    income: ["not_income", "wages", "self_employed", "business_cost"],
    adjustments: ["deduction"],
    deductions: ["deduction"],
    paid: ["paid", "withheld"],
  };
  return rows.filter((r) => kinds[row]?.includes(r.kind));
};

// The result as a few words: "about $664 back", "about $1,200 owed", or the tax alone when what was
// withheld can't be seen.
export const resultWords = (s: Snapshot): string =>
  !s.withholdingKnown
    ? s.totalTaxCents < 0
      ? // Credits that are paid out with no tax owed: money back, not a negative tax.
        `about ${formatWholeDollars(-s.totalTaxCents)} back`
      : `about ${formatWholeDollars(s.totalTaxCents)} of tax`
    : s.refundCents >= 0
      ? `about ${formatWholeDollars(s.refundCents)} back`
      : `about ${formatWholeDollars(-s.refundCents)} owed`;
