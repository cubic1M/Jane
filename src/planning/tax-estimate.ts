import { socialSecurityTax } from "./retirement-taxes";
import type { FilingStatus } from "@/config/tax";
import { ADDITIONAL_STANDARD_AGE, federalParams, type FederalParams } from "@/config/tax-params";
import { TAX_RATES_YEAR, type Bracket } from "@/config/tax-rates";
import { amt } from "@/planning/equity-tax";
import { CREDIT_ORDER } from "@/planning/tax-engine/catalogue";
import {
  beforeChildCredit,
  placeRuleCredits,
  takeFromTax,
  type AppliedCredit,
  type CreditEnd,
  type ForOthers,
} from "@/planning/tax-engine/credits";
import type { RuleResult } from "@/planning/tax-engine/rule";
import { deductibleMortgageInterest, saltCap } from "@/planning/home-taxes";
import { bracketTax, bracketTaxExact } from "@/planning/tax-brackets";
import {
  residentTax,
  stateParts,
  type LocalPart,
  type Residency,
  type StatePart,
} from "@/planning/tax-states";

export { bracketTax };

// The tax estimate (spec step 120): federal and state tax for a year from the person's
// income and profile, with every figure in cents and every one an estimate. Pure. It's a
// planning estimate, not a return: it leaves out what Jane can't see (property tax, most
// credits it has no data for) and says what it assumed.

export type EstimateIncome = {
  // Box 1 wages: gross pay less pre-tax retirement and health deductions.
  wagesCents: number;
  // Wages subject to Social Security, for the self-employment tax cap.
  socialSecurityWagesCents: number;
  // Self-employment: money in less business expenses (step 123).
  selfEmploymentCents: number;
  interestCents: number;
  // Ordinary dividends, including any qualified ones.
  dividendsCents: number;
  qualifiedDividendsCents: number;
  shortTermGainsCents: number;
  longTermGainsCents: number;
  rentalCents: number;
  retirementCents: number;
  unemploymentCents: number;
  // Spec step 173: side income that is a hobby: taxed, with no expenses and no
  // self-employment tax.
  otherCents?: number;
  // Social Security benefits for the year (taxes QA): only the part Publication 915 makes
  // taxable at the other income counts.
  socialSecurityBenefitsCents?: number;
};

export const NO_INCOME: EstimateIncome = {
  wagesCents: 0,
  socialSecurityWagesCents: 0,
  selfEmploymentCents: 0,
  interestCents: 0,
  dividendsCents: 0,
  qualifiedDividendsCents: 0,
  shortTermGainsCents: 0,
  longTermGainsCents: 0,
  rentalCents: 0,
  retirementCents: 0,
  unemploymentCents: 0,
};

export type EstimateInput = {
  year: number;
  filingStatus: FilingStatus;
  childrenUnder17: number;
  otherDependants: number;
  // Age at the end of the year, when the person has told it; null or absent: unknown.
  age?: number | null;
  // The standard deduction's other inputs (standardDeductionFor). Absent or null: not known, and the
  // estimate then takes the regular deduction with no extra amount.
  // A spouse's age and blindness count only on a joint return.
  spouseAge?: number | null;
  blind?: boolean;
  spouseBlind?: boolean;
  // Someone else can claim the person as a dependent: their standard deduction is then limited to
  // their earned income plus a little (26 USC 63(c)(5)). Absent: not said, so the full amount.
  claimedAsDependent?: boolean;
  // A taxable scholarship or fellowship, already inside the income lines (otherCents); it counts as
  // earned income for the dependent's limit only (IRS Pub. 501), nothing is added to income here.
  taxableScholarshipCents?: number;
  // Two-letter state, or null when it isn't known: where the person lives at the year's end.
  state: string | null;
  // Spec step 165: moves in the year, remote work for an employer in another state, and a
  // city or county income tax. Left out: one state all year, no local tax.
  residency?: Residency;
  income: EstimateIncome;
  // Adjustments and deductions Jane can see.
  studentLoanInterestCents: number;
  // Other above-the-line adjustments (an IRA deduction, an HSA contribution outside
  // payroll): step 122's what-ifs.
  otherAdjustmentsCents?: number;
  // Credits Jane works out elsewhere (education, dependent care), not refundable. DEPRECATED for the
  // estimate itself, which takes credits from `ruleResults`; kept for the advice callers that add a
  // what-if credit. It is a Schedule 3 credit: it uses the tax before the child tax credit does, and
  // it is summed with the rule credits.
  otherCreditsCents?: number;
  // The rule engine's verdicts for this year (src/planning/tax-engine, step T13), from a first pass of
  // this same estimate without credits (earnedIncomeCents, agiCents, tax before credits). The estimate
  // takes the credit rules' amounts in CREDIT_ORDER; absent or empty changes nothing. A what-if that
  // re-runs the estimate on a changed income prices an income-sensitive credit again at that run's
  // AGI (T14: the education credits carry the plain data to do it, AmountResult.repricing); a verdict
  // of "no" at the original income stays no.
  ruleResults?: readonly RuleResult[];
  // Spec step 219: the alternative minimum tax preference from ISOs exercised and held.
  amtPreferenceCents?: number;
  // False when the person has not said they are a citizen or green card holder: the earned income
  // credit (resident-only, IRS Pub. 519) is then left out of this estimate. Absent means true, so
  // every caller that does not know keeps today's figure.
  residentCreditsAllowed?: boolean;
  mortgageInterestCents: number;
  // What the mortgages total, for the debt limit (deductibleMortgageInterest): only the interest on
  // the first $750,000 counts ($375,000 married filing separately). Null or absent: the size is not
  // known for this year, so all of the interest counts.
  mortgageBalanceCents?: number | null;
  // Married filing separately only. Whether the spouse itemizes: when they do, the person's standard
  // deduction is zero and they itemize too (26 USC 63(c)(6)(A)). Null or absent: not said, and the
  // estimate then takes the better of the two deductions as for anyone else.
  spouseItemizes?: boolean | null;
  // Married filing separately only. Whether they lived with the spouse at any time in the year: it
  // sets the base amount for taxing Social Security benefits (Pub. 915). Null or absent: not said, and
  // the estimate counts it as yes. False: apart all year, the single base.
  livedWithSpouse?: boolean | null;
  // The dates of birth, when known (an ISO day): the extra standard deduction counts a person as 65
  // on the day BEFORE the 65th birthday (Pub. 501), so someone born on January 1 counts for the year
  // they turn 65, which an age at the year's end cannot show. They take the place of `age` and
  // `spouseAge` for that amount only.
  birthDate?: string | null;
  spouseBirthDate?: string | null;
  // Cash gifts and medical costs PAID SO FAR this year, not projected to the year's end: both are
  // lumpy, so pacing them would invent a gift or a bill. (The high end of the range, T23, paces.)
  charityCents: number;
  medicalCents: number;
  // Property and other state and local taxes the person paid (not withholding).
  otherStateLocalTaxCents: number;
  // Tax already paid toward the year.
  federalWithheldCents: number;
  federalEstimatedPaidCents: number;
  stateWithheldCents: number;
  stateEstimatedPaidCents: number;
};

export type StateEstimate = {
  code: string;
  kind: "none" | "flat" | "brackets" | "approximate";
  taxableCents: number;
  taxCents: number;
  paidCents: number;
  // Positive: a refund. Negative: owed.
  refundCents: number;
  source: string;
  // Figures not confirmed for the year, or a rough rate.
  rough: boolean;
  // Spec step 165: each state that taxes some of the income (one for most people), and
  // the local income tax. taxCents above is their total.
  parts: StatePart[];
  local: LocalPart | null;
};

export type TaxEstimate = {
  year: number;
  filingStatus: FilingStatus;
  totalIncomeCents: number;
  // The part of Social Security counted in income (taxes QA).
  socialSecurityTaxableCents: number;
  adjustments: { halfSelfEmploymentTaxCents: number; studentLoanInterestCents: number };
  agiCents: number;
  deduction: {
    kind: "standard" | "itemized";
    standardCents: number;
    itemizedCents: number;
    itemized: {
      stateLocalTaxCents: number;
      mortgageInterestCents: number;
      charityCents: number;
      medicalCents: number;
    };
    // Cash gifts non-itemizers can deduct (OBBBA, from 2026).
    nonItemizerCharityCents: number;
  };
  qbiCents: number;
  taxableCents: number;
  // The rate on the next dollar of ordinary income.
  marginalRate: number;
  incomeTaxCents: number;
  selfEmploymentTaxCents: number;
  additionalMedicareCents: number;
  netInvestmentIncomeTaxCents: number;
  // Spec step 219: the alternative minimum tax, on top of the regular tax.
  amtCents: number;
  // Only when rule results were given: the credits the rules gave, in the order they were applied,
  // and what could change if Jane learns more. One source with the rule's card: `amountCents` is the
  // rule's own amount.
  ruleCredits?: RuleCredits;
  credits: {
    childTaxCreditCents: number;
    otherDependantCreditCents: number;
    // Refundable parts.
    additionalChildTaxCreditCents: number;
    earnedIncomeCreditCents: number;
  };
  totalTaxCents: number;
  paidCents: number;
  // Positive: a refund. Negative: owed.
  refundCents: number;
  state: StateEstimate | null;
};

export type RuleCredits = {
  // Counted in the total tax (the "sure" end), in CREDIT_ORDER.
  applied: AppliedCredit[];
  nonrefundableCents: number;
  refundableCents: number;
  // Credits that go on someone else's return (a parent's), never counted here.
  forOthers: ForOthers[];
  // Credit rules with no place in CREDIT_ORDER: never counted.
  unplaced: string[];
  // Everything that might apply (rules that cannot tell yet, at their high end): null when it is the
  // same as what was counted.
  mostCredits: {
    applied: AppliedCredit[];
    totalTaxCents: number;
    refundCents: number;
  } | null;
};

const round = (cents: number) => Math.round(cents);
const clamp0 = (cents: number) => Math.max(0, cents);

// The rate on the next dollar: at exactly a bracket's start that is the bracket that starts there
// (Pub. 505 Tax Rate Schedules: "over $12,400" is taxed at 12% from the first dollar above it).
// Earned income for the credits: pay plus net self-employment less half its tax (a loss counts as none).
export const earnedIncomeCents = (
  inc: Pick<EstimateIncome, "wagesCents">,
  seCents: number,
  halfSeCents: number,
) => inc.wagesCents + clamp0(seCents - halfSeCents);

export const marginalRateOf = (incomeCents: number, brackets: readonly Bracket[]) =>
  [...brackets].reverse().find((b) => incomeCents >= b.over)?.rate ?? brackets[0].rate;

// Ordinary tax, with qualified dividends and long-term gains stacked on top at 0/15/20%.
// `year` is the tax year's law (federalParams throws NoTaxParamsError for a year with none). The
// default is only for callers that have not been moved to pass their own year.
export function incomeTax(
  taxableCents: number,
  preferentialCents: number,
  status: FilingStatus,
  year: number = TAX_RATES_YEAR,
): number {
  const p = federalParams(year);
  const preferential = Math.min(clamp0(preferentialCents), clamp0(taxableCents));
  const ordinary = clamp0(taxableCents) - preferential;
  // The pieces are summed unrounded and rounded once: rounding the ordinary tax and each end of the
  // gains stack separately made the tax fall by a cent as the income rose (single, taxable
  // $1,999,999.98 with $0.03 of gains: 69,595,724 against 69,595,725).
  const ordinaryExact = bracketTaxExact(ordinary, p.brackets.value[status]);
  if (preferential === 0) return Math.round(ordinaryExact);
  const gains = p.capitalGains.value[status];
  const stackedExact =
    bracketTaxExact(ordinary + preferential, gains) - bracketTaxExact(ordinary, gains);
  // Never more than taxing it all as ordinary income.
  return Math.round(
    Math.min(
      ordinaryExact + stackedExact,
      bracketTaxExact(clamp0(taxableCents), p.brackets.value[status]),
    ),
  );
}

export function selfEmploymentTax(
  netCents: number,
  socialSecurityWagesCents: number,
  year: number = TAX_RATES_YEAR,
): number {
  const SELF_EMPLOYMENT_TAX = federalParams(year).selfEmployment.value;
  const earnings = netCents * SELF_EMPLOYMENT_TAX.netEarningsShare;
  if (earnings < SELF_EMPLOYMENT_TAX.minimumNetEarnings) return 0;
  const ssBase = clamp0(
    Math.min(earnings, SELF_EMPLOYMENT_TAX.wageBase - socialSecurityWagesCents),
  );
  return round(
    ssBase * SELF_EMPLOYMENT_TAX.socialSecurityRate + earnings * SELF_EMPLOYMENT_TAX.medicareRate,
  );
}

// The child tax credit and credit for other dependants, after the phase-out; and the
// refundable part (additional child tax credit) of what the tax didn't use.
export function childCredits(input: {
  status: FilingStatus;
  children: number;
  others: number;
  agiCents: number;
  earnedCents: number;
  taxBeforeCreditsCents: number;
  year?: number;
}) {
  const CHILD_TAX_CREDIT = federalParams(input.year ?? TAX_RATES_YEAR).ctc.value;
  const full =
    input.children * CHILD_TAX_CREDIT.perChild + input.others * CHILD_TAX_CREDIT.otherDependant;
  const over = clamp0(input.agiCents - CHILD_TAX_CREDIT.phaseOutFrom[input.status]);
  const cut = Math.ceil(over / CHILD_TAX_CREDIT.phaseOutStep) * CHILD_TAX_CREDIT.phaseOutPerStep;
  const allowed = clamp0(full - cut);
  // Children first, then others, against the tax.
  const childPart = Math.min(allowed, input.children * CHILD_TAX_CREDIT.perChild);
  const otherPart = allowed - childPart;
  const usedOther = Math.min(otherPart, clamp0(input.taxBeforeCreditsCents));
  const usedChild = Math.min(childPart, clamp0(input.taxBeforeCreditsCents - usedOther));
  const refundable = Math.min(
    childPart - usedChild,
    input.children * CHILD_TAX_CREDIT.refundablePerChild,
    round(
      clamp0(input.earnedCents - CHILD_TAX_CREDIT.earnedIncomeFloor) *
        CHILD_TAX_CREDIT.refundableRate,
    ),
  );
  return { childCents: usedChild, otherCents: usedOther, refundableCents: clamp0(refundable) };
}

export function earnedIncomeCredit(input: {
  status: FilingStatus;
  children: number;
  earnedCents: number;
  agiCents: number;
  investmentIncomeCents: number;
  // Age at the end of the year; without children the credit is only for 25 to 64, so an
  // unknown age counts none.
  age?: number | null;
  year?: number;
}): number {
  const EITC = federalParams(input.year ?? TAX_RATES_YEAR).eitc.value;
  if (input.status === "married_separate") return 0;
  if (
    input.children === 0 &&
    (input.age == null || input.age < EITC.childlessMinAge || input.age > EITC.childlessMaxAge)
  )
    return 0;
  if (input.investmentIncomeCents > EITC.investmentIncomeLimit) return 0;
  const n = Math.min(3, Math.max(0, input.children));
  const phaseIn = Math.min(EITC.maxCredit[n], input.earnedCents * EITC.phaseInRate[n]);
  const from = (
    input.status === "married_joint" ? EITC.phaseOutFrom.married_joint : EITC.phaseOutFrom.single
  )[n];
  const income = Math.max(input.earnedCents, input.agiCents);
  const credit = Math.min(
    phaseIn,
    EITC.maxCredit[n] - clamp0(income - from) * EITC.phaseOutRate[n],
  );
  return clamp0(round(credit));
}

function studentLoanDeduction(
  paidCents: number,
  magiCents: number,
  status: FilingStatus,
  year: number,
): number {
  const STUDENT_LOAN_INTEREST = federalParams(year).studentLoanInterest.value;
  const range = STUDENT_LOAN_INTEREST.phaseOut[status];
  if (!range) return 0;
  const base = Math.min(paidCents, STUDENT_LOAN_INTEREST.max);
  const [from, to] = range;
  if (magiCents <= from) return base;
  if (magiCents >= to) return 0;
  return round(base * (1 - (magiCents - from) / (to - from)));
}

// The state (and local) estimate: every state's part, totalled, against what was withheld
// and paid to the states. Named after the state lived in at the year's end.
function stateEstimate(input: EstimateInput, agiCents: number): StateEstimate | null {
  if (!input.state && !input.residency?.moves.length) return null;
  const { parts, local } = stateParts({
    year: input.year,
    state: input.state,
    residency: input.residency,
    who: input,
    agiCents,
    wagesCents: input.income.wagesCents,
  });
  const home = parts.filter((p) => p.residence !== "nonresident").at(-1) ?? parts.at(-1) ?? null;
  if (!home) return null;
  const paid = input.stateWithheldCents + input.stateEstimatedPaidCents;
  const tax = parts.reduce((s, p) => s + p.taxCents, 0) + (local?.taxCents ?? 0);
  return {
    code: home.code,
    kind: home.kind !== "none" ? home.kind : (parts.find((p) => p.kind !== "none")?.kind ?? "none"),
    // As if a resident all year: each part's share is of this.
    taxableCents: residentTax(home.code, clamp0(agiCents), input)?.taxableCents ?? 0,
    taxCents: tax,
    paidCents: paid,
    refundCents: paid - tax,
    source: home.source,
    rough: parts.some((p) => p.rough),
    parts,
    local,
  };
}

// Spec step 124: short- and long-term gains netted. A net gain counts as income, its long-
// term part (up to the net) at the capital gains rates; a net loss comes off income only up
// to the limit.
function netCapital(stCents: number, ltCents: number, status: FilingStatus, year: number) {
  const CAPITAL_LOSS_LIMIT = federalParams(year).capitalLoss.value;
  const net = stCents + ltCents;
  if (net < 0) {
    const limit =
      status === "married_separate"
        ? CAPITAL_LOSS_LIMIT.marriedSeparate
        : CAPITAL_LOSS_LIMIT.normal;
    return { incomeCents: Math.max(net, -limit), longTermCents: 0 };
  }
  return { incomeCents: net, longTermCents: Math.max(0, Math.min(ltCents, net)) };
}

// The standard deduction for a person's situation, in the year's own figures (Rev. Proc. 2024-40 for
// 2025, 2025-32 for 2026; IRS Pub. 501 (2025), read 2026-11-27, Tables 7 and 8):
//  - the regular amount for the filing status;
//  - for someone who can be claimed as a dependent, the greater of the year's floor or earned income
//    plus the year's add-on, never more than the regular amount (a taxable scholarship counts as earned);
//  - plus one additional amount for each of the person's age 65 or older, the person's blindness and,
//    on a joint return, the spouse's age and blindness. The amount is higher for an unmarried person.
// Age is the age at the year's end. A person turns 65 "on the day before" the birthday (Pub. 501), so
// someone born on January 1 counts for the year they turn 65 although their age at December 31 still
// reads 64: an age alone cannot show that, so a birth date (when known) is read instead.
export function standardDeductionFor(
  p: FederalParams,
  s: {
    status: FilingStatus;
    age?: number | null;
    spouseAge?: number | null;
    birthDate?: string | null;
    spouseBirthDate?: string | null;
    blind?: boolean;
    spouseBlind?: boolean;
    claimedAsDependent?: boolean;
    earnedCents: number;
    taxableScholarshipCents?: number;
  },
): number {
  const regular = p.standardDeduction.value[s.status];
  const dep = p.dependentStandard.value;
  const base = s.claimedAsDependent
    ? Math.min(
        regular,
        Math.max(
          dep.floor,
          // A loss and a scholarship are combined before the floor (Pub. 501 Table 8, line 1).
          clamp0(s.earnedCents + (s.taxableScholarshipCents ?? 0)) + dep.plusEarned,
        ),
      )
    : regular;
  const married = s.status === "married_joint" || s.status === "married_separate";
  // A birth date decides it exactly: 65 on the day before the 65th birthday, so born on or before
  // January 1 of (year - 64) ("born before January 2, 1961" for 2025, Pub. 501 (2025), read
  // 2026-11-27). Without one, the age at the year's end.
  const senior = (age?: number | null, born?: string | null) =>
    (
      born
        ? born <= `${p.year - ADDITIONAL_STANDARD_AGE + 1}-01-01`
        : age != null && age >= ADDITIONAL_STANDARD_AGE
    )
      ? 1
      : 0;
  const joint = s.status === "married_joint";
  const boxes =
    senior(s.age, s.birthDate) +
    (s.blind ? 1 : 0) +
    (joint ? senior(s.spouseAge, s.spouseBirthDate) + (s.spouseBlind ? 1 : 0) : 0);
  const per = p.additionalStandard.value[married ? "married" : "unmarried"];
  return base + boxes * per;
}

// The cash gifts a person who does not itemize may deduct beside the standard deduction (26 USC
// 170(p): $1,000, $2,000 on a joint return; none before 2026). What the itemized total has to beat is
// the standard deduction plus this (Tax T6), so every reader of the choice adds it.
export function nonItemizerGift(p: FederalParams, status: FilingStatus, charityCents: number) {
  const cap =
    status === "married_joint"
      ? p.charity.value.nonItemizer.marriedJoint
      : p.charity.value.nonItemizer.normal;
  return Math.min(clamp0(charityCents), cap);
}

// Prices the year in input.year with that year's law; throws NoTaxParamsError for a year Jane has no
// figures for (never another year's figures).
export function estimateTaxes(input: EstimateInput): TaxEstimate {
  const P = federalParams(input.year);
  const status = input.filingStatus;
  const inc = input.income;
  const capital = netCapital(inc.shortTermGainsCents, inc.longTermGainsCents, status, input.year);
  const se = clamp0(inc.selfEmploymentCents);
  const seTax = selfEmploymentTax(se, inc.socialSecurityWagesCents, input.year);
  const halfSe = round(seTax / 2);
  const totalIncome =
    inc.wagesCents +
    inc.selfEmploymentCents +
    inc.interestCents +
    inc.dividendsCents +
    capital.incomeCents +
    inc.rentalCents +
    inc.retirementCents +
    inc.unemploymentCents +
    (inc.otherCents ?? 0);
  // Taxes QA: Social Security's taxable part, from provisional income (step 271's rule).
  // Publication 915 (2026) Worksheet 1: the income compared with the base amounts is the other income
  // less the adjustments on Schedule 1 lines 11 to 20, 23 and 25 (half the self-employment tax, an IRA
  // or HSA deduction): NOT the student loan interest deduction (line 21), which is figured after it.
  // Married filing separately and lived with the spouse at any time in the year: base $0, 85%. Not
  // said (null or absent) counts as lived together, the usual case for a separate return; the loader
  // says so in a line.
  const ssTaxable = inc.socialSecurityBenefitsCents
    ? socialSecurityTax({
        benefitsCents: inc.socialSecurityBenefitsCents,
        otherIncomeCents: totalIncome - halfSe - (input.otherAdjustmentsCents ?? 0),
        status: status === "married_joint" ? "married_joint" : "single",
        separateTogether: status === "married_separate" && input.livedWithSpouse !== false,
      }).taxableCents
    : 0;
  const beforeStudent = totalIncome + ssTaxable - halfSe;
  const studentLoan = studentLoanDeduction(
    input.studentLoanInterestCents,
    beforeStudent,
    status,
    input.year,
  );
  const agi = beforeStudent - studentLoan - (input.otherAdjustmentsCents ?? 0);

  const stateTaxSeen =
    input.stateWithheldCents + input.stateEstimatedPaidCents + input.otherStateLocalTaxCents;
  const itemized = {
    stateLocalTaxCents: Math.min(stateTaxSeen, saltCap(agi, status, input.year)),
    mortgageInterestCents: deductibleMortgageInterest(P, {
      status,
      interestCents: input.mortgageInterestCents,
      balanceCents: input.mortgageBalanceCents ?? null,
    }).cents,
    charityCents: clamp0(input.charityCents - round(clamp0(agi) * P.charity.value.floorShare)),
    medicalCents: clamp0(input.medicalCents - round(clamp0(agi) * P.medical.value.floorShare)),
  };
  const itemizedTotal = Object.values(itemized).reduce((a, b) => a + b, 0);
  // Earned income for a dependent's limit: pay plus net self-employment (a loss comes off) less half the
  // self-employment tax (Pub. 501 Table 8; the scholarship is added inside standardDeductionFor).
  const fullStandard = standardDeductionFor(P, {
    status,
    age: input.age,
    spouseAge: input.spouseAge,
    birthDate: input.birthDate,
    spouseBirthDate: input.spouseBirthDate,
    blind: input.blind,
    spouseBlind: input.spouseBlind,
    claimedAsDependent: input.claimedAsDependent,
    earnedCents: inc.wagesCents + inc.selfEmploymentCents - halfSe,
    taxableScholarshipCents: input.taxableScholarshipCents,
  });
  // A person who files separately from a spouse who itemizes has no standard deduction: they itemize
  // too, whatever it comes to (26 USC 63(c)(6)(A); Pub. 501, Standard Deduction).
  const forced = status === "married_separate" && input.spouseItemizes === true;
  const standard = forced ? 0 : fullStandard;
  // Like with like: what a person who does not itemize deducts is the full standard deduction PLUS
  // the cash gifts they may take beside it (26 USC 170(p); none before 2026), so that whole amount
  // is what the itemized total has to beat. Comparing it with the standard deduction alone chose
  // itemizing for a person whose standard deduction and gifts together were larger (audit 4.5.3).
  const standardGift = forced ? 0 : nonItemizerGift(P, status, input.charityCents);
  const itemizes = forced || itemizedTotal > standard + standardGift;
  const nonItemizerCharity = itemizes ? 0 : standardGift;
  const beforeClamp = agi - (itemizes ? itemizedTotal : standard) - nonItemizerCharity;
  const afterDeduction = clamp0(beforeClamp);
  // QBI: 20% of self-employment income less half the SE tax, capped at 20% of taxable
  // income before it; only below the threshold, where its limits start.
  const preferential = inc.qualifiedDividendsCents + capital.longTermCents;
  const qbi =
    afterDeduction <= P.qbi.value.threshold[status]
      ? round(
          Math.min(
            clamp0(se - halfSe) * P.qbi.value.rate,
            clamp0(afterDeduction - preferential) * P.qbi.value.rate,
          ),
        )
      : 0;
  const taxable = clamp0(afterDeduction - qbi);
  // What AMT starts from keeps a negative: an unused deduction is added back whole (Form 6251 line 1b).
  const taxableBeforeClamp = beforeClamp - qbi;

  const ordinaryTax = incomeTax(taxable, preferential, status, input.year);
  const earned = earnedIncomeCents(inc, se, halfSe);
  const addlMedicare = round(
    clamp0(
      inc.wagesCents +
        se * P.selfEmployment.value.netEarningsShare -
        P.additionalMedicare.value.threshold[status],
    ) * P.additionalMedicare.value.rate,
  );
  const investmentIncome =
    inc.interestCents + inc.dividendsCents + clamp0(capital.incomeCents) + inc.rentalCents;
  const niit = round(
    Math.min(
      clamp0(investmentIncome),
      clamp0(agi - P.netInvestmentIncomeTax.value.threshold[status]),
    ) * P.netInvestmentIncomeTax.value.rate,
  );
  // Spec step 219: the alternative minimum tax, when there's a preference to count. Worked out before
  // the child credits: they are limited by the tax on Form 1040 line 18, which has the AMT in it
  // (Schedule 8812 instructions, Credit Limit Worksheet A line 1, read 2026-11-29), so the credit can
  // offset it. Not the other way round: the AMT is the tentative tax less the regular tax BEFORE credits.
  const amtResult =
    (input.amtPreferenceCents ?? 0) > 0
      ? amt({
          status,
          taxableCents: taxableBeforeClamp,
          addBackCents: itemizes ? itemized.stateLocalTaxCents : standard,
          preferenceCents: input.amtPreferenceCents!,
          regularTaxCents: ordinaryTax,
          // Form 6251 line 13 carries the gains and qualified dividends whole (not capped at regular
          // taxable income, which may be zero below the standard deduction); amt() caps them at its
          // own base. The regular ordinary income under them (line 20) stays the clamped figure.
          preferentialCents: preferential,
          regularOrdinaryCents: taxable - Math.min(preferential, taxable),
          year: input.year,
        })
      : { amtCents: 0 };
  // The credits in form order (tax roadmap 1.5, Tax T13). Form 1040 line 18 is the tax with the AMT in
  // it. The Schedule 3 credits (care, education, saver's: the rules' credits and the deprecated
  // otherCreditsCents) use it first, each limited to the tax left, because the child tax credit is
  // limited to line 18 LESS Schedule 3 lines 1 to 4 (Schedule 8812 instructions, Credit Limit Worksheet
  // A, read 2026-11-29). The child tax credit takes what is left; refundable parts come last and are
  // not limited by the tax.
  const line18 = ordinaryTax + amtResult.amtCents;
  const creditsAt = (end: CreditEnd) => {
    // Priced at this run's own AGI, so a what-if that changes income prices an income-sensitive
    // credit (the education credits' phase-out) again (tax roadmap T14).
    const placed = placeRuleCredits(input.ruleResults ?? [], CREDIT_ORDER, end, {
      p: P,
      magiCents: agi,
    });
    const legacy = Math.min(input.otherCreditsCents ?? 0, clamp0(line18));
    const before = takeFromTax(placed.items.filter(beforeChildCredit), clamp0(line18) - legacy);
    const child = childCredits({
      status,
      children: input.childrenUnder17,
      others: input.otherDependants,
      agiCents: agi,
      earnedCents: earned,
      taxBeforeCreditsCents: before.leftCents,
      year: input.year,
    });
    const after = takeFromTax(
      placed.items.filter((i) => !beforeChildCredit(i)),
      before.leftCents - child.childCents - child.otherCents,
    );
    const applied = [...before.applied, ...after.applied];
    return {
      placed,
      applied,
      child,
      legacy,
      ruleTaken: applied.reduce((s, a) => s + a.nonrefundableUsedCents, 0),
      ruleRefundable: applied.reduce((s, a) => s + a.refundableCents, 0),
    };
  };
  const used = creditsAt("sure");
  const child = used.child;
  // A person someone else can claim as a dependent gets no earned income credit when they have no
  // qualifying child of their own (a child of 17 or 18 is counted in otherDependants, so with any other
  // dependant the guard leaves the credit as it was): Pub. 596, Rule 12 for filers with no qualifying child, "you cannot be
  // the dependent of another person" (https://www.irs.gov/publications/p596, the 2025 edition for 2025
  // returns, read 2026-11-29; the 2026 edition is not out).
  const eitc =
    input.residentCreditsAllowed === false ||
    (input.claimedAsDependent === true &&
      input.childrenUnder17 === 0 &&
      input.otherDependants === 0)
      ? 0
      : earnedIncomeCredit({
          status,
          children: input.childrenUnder17,
          earnedCents: earned,
          agiCents: agi,
          investmentIncomeCents: investmentIncome,
          age: input.age,
          year: input.year,
        });
  const totalTaxWith = (c: ReturnType<typeof creditsAt>) =>
    amtResult.amtCents +
    ordinaryTax -
    c.child.childCents -
    c.child.otherCents -
    c.legacy -
    c.ruleTaken +
    seTax +
    addlMedicare +
    niit -
    c.child.refundableCents -
    eitc -
    c.ruleRefundable;
  const totalTax = totalTaxWith(used);
  const paid = input.federalWithheldCents + input.federalEstimatedPaidCents;
  let ruleCredits: RuleCredits | undefined;
  if (input.ruleResults && input.ruleResults.length > 0) {
    const most = creditsAt("most");
    const mostTax = totalTaxWith(most);
    ruleCredits = {
      applied: used.applied,
      nonrefundableCents: used.ruleTaken,
      refundableCents: used.ruleRefundable,
      forOthers: [...most.placed.forOthers],
      unplaced: [...used.placed.unplaced],
      mostCredits:
        mostTax === totalTax
          ? null
          : { applied: most.applied, totalTaxCents: mostTax, refundCents: paid - mostTax },
    };
  }

  return {
    year: input.year,
    filingStatus: status,
    totalIncomeCents: totalIncome + ssTaxable,
    socialSecurityTaxableCents: ssTaxable,
    adjustments: { halfSelfEmploymentTaxCents: halfSe, studentLoanInterestCents: studentLoan },
    agiCents: agi,
    deduction: {
      kind: itemizes ? "itemized" : "standard",
      standardCents: standard,
      itemizedCents: itemizedTotal,
      itemized,
      nonItemizerCharityCents: nonItemizerCharity,
    },
    qbiCents: qbi,
    taxableCents: taxable,
    marginalRate: marginalRateOf(
      taxable - Math.min(preferential, taxable),
      P.brackets.value[status],
    ),
    incomeTaxCents: ordinaryTax,
    selfEmploymentTaxCents: seTax,
    additionalMedicareCents: addlMedicare,
    netInvestmentIncomeTaxCents: niit,
    amtCents: amtResult.amtCents,
    ...(ruleCredits ? { ruleCredits } : {}),
    credits: {
      childTaxCreditCents: child.childCents,
      otherDependantCreditCents: child.otherCents,
      additionalChildTaxCreditCents: child.refundableCents,
      earnedIncomeCreditCents: eitc,
    },
    totalTaxCents: totalTax,
    paidCents: paid,
    refundCents: paid - totalTax,
    state: stateEstimate(input, agi),
  };
}

// What each rule credit does in this estimate: the refund with the credit in, against the refund with
// the rule's verdict left out, both at the end that counts everything that might apply. This is the
// estimate's own figure for the credit, including any child credit it displaces (the Schedule 3 credits
// use the tax first), so a card that quotes it never promises more than the estimate gives. `base` is
// estimateTaxes(input) with input.ruleResults.
export function creditWorths(input: EstimateInput, base: TaxEstimate): Record<string, number> {
  const refundAtMost = (e: TaxEstimate) => e.ruleCredits?.mostCredits?.refundCents ?? e.refundCents;
  const out: Record<string, number> = {};
  const counted = base.ruleCredits?.mostCredits?.applied ?? base.ruleCredits?.applied ?? [];
  for (const id of new Set(counted.map((a) => a.ruleId))) {
    const without = estimateTaxes({
      ...input,
      ruleResults: (input.ruleResults ?? []).filter((r) => r.ruleId !== id),
    });
    out[id] = Math.max(0, refundAtMost(base) - refundAtMost(without));
  }
  return out;
}
