import { describe, expect, it } from "vitest";
import { federalParams } from "@/config/tax-params";
import { federalTaxOf, lawYearOf } from "@/planning/student-tax";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { STUDENT_CREDIT_DETECTORS } from "./student-credits";
import { runDetectors } from "./index";

// Walk fault 2 (Nov 28): the student loan card said "save $250 a year" for a person whose Taxes page
// showed $210 of tax for the year (taxable $2,100). The card grossed take-home pay up by 1.3
// (netToGross); the estimate uses take-home pay as it is when it has no pay stubs. One income basis
// for both, the estimate's own, and the saving is never more than the tax owed before it.

const tx = (date: string, amountCents: number, description: string, pfc: string | null = null) => ({
  date,
  amountCents,
  description,
  pfc,
  accountId: "checking",
});
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// 26 fortnightly paychecks from Jan 2: a year of pay by its schedule, $700 each = $18,200.
const paydays = Array.from({ length: 26 }, (_, i) => addDays("2026-01-02", i * 14)).filter(
  (d) => d <= "2026-11-13",
);
const STUBS_UNKNOWN = {
  year: 2026,
  status: "needed" as const,
  advice: false,
  holdCents: 0,
  taxSoFarCents: 0,
  paidSoFarCents: 0,
  keptApartCents: 0,
  withholdingKnown: false,
  unknowns: [],
  confidence: { percent: 50, reason: "test" },
};

const data = (withholdingKnown?: boolean): ProfileInput => ({
  today: "2026-11-18",
  transactions: [
    ...paydays.map((d) => tx(d, -70_000, "TARGET CORP PAYROLL PPD", "INCOME_SALARY")),
    ...["2026-08-05", "2026-09-05", "2026-10-05", "2026-11-05"].map((d) =>
      tx(d, 21_740, "NELNET STUDENT LN PAYMENT", "LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT"),
    ),
  ],
  accounts: [{ id: "checking", type: "depository", subtype: "checking", balanceCents: 164_025 }],
  liabilities: [],
  told: { home_state: "CA", claimed_as_dependent: "no", filing_status: "single" },
  ...(withholdingKnown === undefined
    ? {}
    : { extras: { householdMembers: 1, taxSetAside: { ...STUBS_UNKNOWN, withholdingKnown } } }),
});

const card = (d: ProfileInput) =>
  runDetectors({ profile: buildProfile(d), data: d }, STUDENT_CREDIT_DETECTORS).find(
    (x) => x.topic === "student_loan_interest",
  );

describe("the student loan interest card's income basis", () => {
  const std = federalParams(2026).standardDeduction.value.single;
  // The Taxes page's own figure for this person: take-home pay $18,200 as wages.
  const owed = federalTaxOf(1_820_000, "single", false, 1_820_000, 2026);

  it("hand example: $18,200 less the $16,100 standard deduction is $2,100 of income, $210 of tax", () => {
    expect(1_820_000 - std).toBe(210_000);
    expect(owed).toBe(21_000);
  });

  it("with no pay stubs the card uses take-home pay as it is: it saves $210, never more than the tax owed", () => {
    const s = card(data(false))!;
    expect(s).toBeDefined();
    expect(s.worthCents).toBe(21_000);
    expect(s.worthCents).toBeLessThanOrEqual(owed);
    expect(s.headline).toContain("$210");
    expect(s.headline).not.toContain("$250");
    expect(lawYearOf("2026-11-18")).toBe(2026);
  });

  it("with pay stubs, or with no estimate to ask, it grosses take-home up as before", () => {
    expect(card(data(true))!.worthCents).toBe(25_000);
    expect(card(data())!.worthCents).toBe(25_000);
  });
});
