import type { FilingStatus } from "@/config/tax";

// Tax parameters by tax year (Tax T1, docs: reports/Tax engine roadmap.md part 1.2). Every figure of
// a year's law lives in one file per year and jurisdiction, wrapped in `Cited`: the value, the
// web address of the primary source it was read at, where in that source, the day it was read, and
// how far it can be trusted. Money is in integer cents; rates are fractions.

// verified: read at the primary source (the IRS Revenue Procedure, a form's instructions, the Code).
// draft: read in an IRS draft document; shown with "(IRS draft instructions)".
// unconfirmed: not read at a primary source; a rule that needs it can't state an amount.
// awaited: its source has not published it yet (Tax T32b); it holds no value, and reading it throws
// NoTaxParamsError with the year and the group (see awaited.ts).
export type ParamStatus = "verified" | "draft" | "unconfirmed" | "awaited";

export type Cited<T> = Readonly<{
  value: T;
  // An https address on an allow-listed host (see ALLOWED_SOURCE_HOSTS).
  source: string;
  // More primary sources for the same figure group, when one document isn't enough.
  alsoSources?: readonly string[];
  // Where in the source: a section, table, line or page.
  where: string;
  // The day (ISO) the figure was read at the source.
  checkedOn: string;
  status: ParamStatus;
  // Set when something in this group is not confirmed at its source, or the source and the value
  // disagree. The completeness test lists every note, so none can be forgotten.
  verify?: string;
}>;

export const ALLOWED_SOURCE_HOSTS = [
  "irs.gov",
  "ftb.ca.gov",
  "law.cornell.edu",
  "congress.gov",
  "federalregister.gov",
] as const;

// A bracket: the rate applies to income over `over` (cents), up to the next bracket.
export type Bracket = { over: number; rate: number };

type ByStatus<T> = Readonly<Record<FilingStatus, T>>;
type Four<T> = readonly [T, T, T, T];
type NormalJoint = { normal: number; marriedJoint: number };

export type FederalParams = Readonly<{
  year: number;
  // Rev. Proc. tables 1 to 4: ordinary income.
  brackets: Cited<ByStatus<readonly Bracket[]>>;
  // Long-term gains and qualified dividends: 0% / 15% / 20%.
  capitalGains: Cited<ByStatus<readonly Bracket[]>>;
  standardDeduction: Cited<ByStatus<number>>;
  // Per person 65 or older (or blind).
  additionalStandard: Cited<{ unmarried: number; married: number }>;
  // Someone who can be claimed as a dependent: the standard deduction is the greater of `floor` or
  // earned income plus `plusEarned`, never more than the regular amount (26 USC 63(c)(5)).
  dependentStandard: Cited<{ floor: number; plusEarned: number }>;
  // Income tax withholding for a single person on the default Form W-4 (Pub. 15-T, the annual percentage
  // method): the year's pay less `adjustment` (Worksheet 1A, line 1g) has nothing withheld on its first
  // `zeroBand`, then the brackets. The two together equal the standard deduction for a single person.
  withholding: Cited<{ adjustment: number; zeroBand: number }>;
  // A net capital loss comes off other income up to this much a year.
  capitalLoss: Cited<{ normal: number; marriedSeparate: number }>;
  ctc: Cited<{
    perChild: number;
    refundablePerChild: number;
    earnedIncomeFloor: number;
    refundableRate: number;
    otherDependant: number;
    phaseOutStep: number;
    phaseOutPerStep: number;
    phaseOutFrom: ByStatus<number>;
  }>;
  eitc: Cited<{
    // By qualifying children: 0, 1, 2, 3 or more.
    maxCredit: Four<number>;
    phaseInRate: Four<number>;
    phaseOutRate: Four<number>;
    phaseOutFrom: { single: Four<number>; married_joint: Four<number> };
    investmentIncomeLimit: number;
    childlessMinAge: number;
    childlessMaxAge: number;
  }>;
  selfEmployment: Cited<{
    netEarningsShare: number;
    socialSecurityRate: number;
    medicareRate: number;
    wageBase: number;
    minimumNetEarnings: number;
  }>;
  payroll: Cited<{ socialSecurityRate: number; medicareRate: number }>;
  additionalMedicare: Cited<{ rate: number; threshold: ByStatus<number> }>;
  netInvestmentIncomeTax: Cited<{ rate: number; threshold: ByStatus<number> }>;
  qbi: Cited<{ rate: number; threshold: ByStatus<number> }>;
  // The OBBBA deductions for tax years 2025 to 2028 (Schedule 1-A).
  obbba: Cited<{
    firstYear: number;
    lastYear: number;
    tips: ObbbaLine;
    overtime: ObbbaLine;
    carLoanInterest: ObbbaLine;
    step: number;
    senior: {
      perPerson: number;
      minAge: number;
      phaseOutFrom: NormalJoint;
      phaseOutRate: number;
      rule: string;
    };
  }>;
  savers: Cited<{
    taxYear: number;
    agiLimit: ByStatus<number>;
    maxContribution: number;
    lowestRate: number;
    iraDeadline: string;
    rule: string;
  }>;
  saversMatch: Cited<{
    firstYear: number;
    shownFrom: string;
    shownUntil: string;
    rate: number;
    maxContribution: number;
    phaseOut: ByStatus<readonly [number, number]>;
    rule: string;
  }>;
  rothCatchUp: Cited<{
    priorYearFicaWagesOver: number;
    requiredFrom: number;
    rule: string;
    overByCatchUpYear: Readonly<Record<number, number>>;
  }>;
  // Null: not allowed (married filing separately).
  studentLoanInterest: Cited<{
    max: number;
    phaseOut: Readonly<Record<FilingStatus, readonly [number, number] | null>>;
  }>;
  salt: Cited<{
    cap: { normal: number; marriedSeparate: number };
    phaseDownFrom: { normal: number; marriedSeparate: number };
    phaseDownRate: number;
    floor: { normal: number; marriedSeparate: number };
  }>;
  // Home mortgage interest counts on this much acquisition debt (26 USC 163(h)(3)(B)(ii), (F)); a
  // higher limit ($1,000,000, $500,000 separate) applies to debt incurred before December 16, 2017.
  mortgageDebt: Cited<{ normal: number; marriedSeparate: number }>;
  charity: Cited<{ floorShare: number; nonItemizer: NormalJoint }>;
  medical: Cited<{ floorShare: number }>;
  contributionLimits: Cited<{
    workplace: number;
    workplaceCatchUp50: number;
    workplaceCatchUp60to63: number;
    ira: number;
    iraCatchUp50: number;
    hsaSelf: number;
    hsaFamily: number;
    hsaCatchUp55: number;
    healthFsa: number;
    dependentCareFsa: number;
    dependentCareFsaMarriedSeparate: number;
  }>;
  // The child and dependent care credit (OBBBA, from 2026).
  dependentCare: Cited<{
    costLimit: readonly [number, number];
    topShare: number;
    middleShare: number;
    bottomShare: number;
    firstStepFrom: number;
    secondStepFrom: NormalJoint;
    stepSize: NormalJoint;
  }>;
  education: Cited<{
    aotcMax: number;
    llcRate: number;
    llcCostLimit: number;
    phaseOut: {
      single: readonly [number, number];
      married_joint: readonly [number, number];
    };
  }>;
  // The American opportunity credit's own figures (26 USC 25A(b), (i); Form 8863): the education
  // group above holds the phase-out and the lifetime learning figures both credits share.
  aotc: Cited<{
    // 100% of the first `firstCents` of adjusted qualified expenses, `secondRate` of the next
    // `secondCents`.
    firstCents: number;
    secondCents: number;
    secondRate: number;
    // The share of the credit paid even with no tax owed.
    refundableShare: number;
    // The credit is open for at most this many tax years per student, and only before the student
    // has completed this many years of postsecondary education.
    maxClaimYears: number;
    firstYearsOfStudy: number;
    // The first tax year the student, spouse and filer must each have a Social Security number
    // (25A(g)(1) as amended by Pub. L. 119-21 section 70606).
    ssnRequiredFromYear: number;
    // Form 8863 line 7: under `refundableAgeCutoff` at the year's end, a student who is under
    // `adultAge`, or a full-time student (`fullTimeStudentMonths` calendar months) with a living
    // parent and no joint return, cannot take the refundable part.
    refundableAgeCutoff: number;
    adultAge: number;
    fullTimeStudentMonths: number;
  }>;
  // Tax year 2025 home energy credits, kept here until the 2025 file exists (T3).
  energy: Cited<{
    rate: number;
    improvementCap: number;
    heatPumpCap: number;
    homeEnds: string;
    vehicleEnds: string;
  }>;
  amt: Cited<{
    exemption: ByStatus<number>;
    phaseOutStart: ByStatus<number>;
    phaseOutRate: number;
    lowRate: number;
    highRate: number;
    highRateFrom: ByStatus<number>;
  }>;
  // Cents per mile (72.5, not 7,250).
  mileage: Cited<{
    businessCentsPerMile: number;
    businessByPeriod: readonly { from: string; to: string; centsPerMile: number }[];
  }>;
  homeOffice: Cited<{ perSquareFoot: number; maxSquareFeet: number }>;
}>;

type ObbbaLine = {
  max: NormalJoint;
  phaseOutFrom: NormalJoint;
  cutPerStep: number;
  joint: boolean;
  rule: string;
};
