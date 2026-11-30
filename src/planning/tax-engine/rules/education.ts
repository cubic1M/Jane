import type { FederalParams } from "@/config/tax-params";
import { fact, type TaxHousehold } from "@/planning/tax-engine/facts";
import type {
  AmountResult,
  Condition,
  Need,
  RuleContext,
  TaxRule,
} from "@/planning/tax-engine/rule";
import { figureOf, paramRef, type Figure } from "@/planning/tax-engine/trace";
import { and, triOf, type Tri } from "@/planning/tax-engine/tri";

// The education credits (tax roadmap step T14): the American opportunity credit (`aotc`) and the
// lifetime learning credit (`llc`), Form 8863 and Publication 970. They are one student's choice:
// the same expenses cannot be used for both, and the American opportunity credit is never smaller
// (it is $2,500 at most where the lifetime credit is $2,000), so `llc` says yes only when `aotc`
// says no, and `aotc` yes shuts `llc` out. Every figure comes from the year's cited parameters
// (`education` and `aotc` groups); nothing is a number here.
//
// Not built (listed, not hidden): the credit on a dependent child's tuition (the household has no
// tuition fact for a member), tax-free help from an employer (Publication 970 takes it off the
// expenses too), modified AGI for a person who excludes foreign or Puerto Rico income (the rule
// reads AGI), and a student with more than one school (one fact for the year's expenses).

const P970 = "https://www.irs.gov/publications/p970";
const F8863 = "https://www.irs.gov/instructions/i8863";

const key = (k: Need["key"]): Need => ({ key: k });

// --- The arithmetic, shared by the rules and by every other reader of an education credit -----

// The share of a credit left over the income range: Form 8863 lines 4 to 6 (and 15 to 17): all of
// it at or below the start, none at or above the end, else the part of the range left, rounded to
// three places as the form says.
export function phaseShare(magiCents: number, [from, to]: readonly [number, number]): number {
  if (magiCents >= to) return 0;
  if (magiCents <= from) return 1;
  return Math.round(((to - magiCents) / (to - from)) * 1000) / 1000;
}

const rangeOf = (p: FederalParams, joint: boolean) =>
  joint ? p.education.value.phaseOut.married_joint : p.education.value.phaseOut.single;

// The American opportunity credit before the income phase-out: 100% of the first $2,000 and 25% of
// the next $2,000 (Form 8863 lines 27 to 30).
export function aotcBeforePhaseOut(p: FederalParams, expensesCents: number): number {
  const a = p.aotc.value;
  const first = Math.min(Math.max(0, expensesCents), a.firstCents);
  const second = Math.min(Math.max(0, expensesCents - a.firstCents), a.secondCents);
  return Math.round(first + a.secondRate * second);
}

// The lifetime learning credit before the phase-out: 20% of up to $10,000 (lines 11 and 12).
export function llcBeforePhaseOut(p: FederalParams, expensesCents: number): number {
  const e = p.education.value;
  return Math.round(Math.min(Math.max(0, expensesCents), e.llcCostLimit) * e.llcRate);
}

export type EducationAmounts = Readonly<{
  // After the phase-out.
  creditCents: number;
  // 40% of it is paid even with no tax owed, when the refundable part is allowed (line 8).
  refundableCents: number;
  nonrefundableCents: number;
  share: number;
}>;

export function aotcAmounts(
  p: FederalParams,
  input: { expensesCents: number; magiCents: number; joint: boolean; refundable: boolean },
): EducationAmounts {
  const share = phaseShare(input.magiCents, rangeOf(p, input.joint));
  const creditCents = Math.round(aotcBeforePhaseOut(p, input.expensesCents) * share);
  const refundableCents = input.refundable
    ? Math.round(creditCents * p.aotc.value.refundableShare)
    : 0;
  return { creditCents, refundableCents, nonrefundableCents: creditCents - refundableCents, share };
}

export function llcAmounts(
  p: FederalParams,
  input: { expensesCents: number; magiCents: number; joint: boolean },
): EducationAmounts {
  const share = phaseShare(input.magiCents, rangeOf(p, input.joint));
  const creditCents = Math.round(llcBeforePhaseOut(p, input.expensesCents) * share);
  return { creditCents, refundableCents: 0, nonrefundableCents: creditCents, share };
}

// --- Reading the household ------------------------------------------------------------------

// A birth fact is a date ("1999-04-02"), a year ("1999") or two possible years ("1998/1999"): the
// ages the person is at the end of the tax year, lowest and highest.
function agesAtYearEnd(h: TaxHousehold): readonly [number, number] | null {
  const raw = fact<string>(h, "person.birth_date").value;
  if (typeof raw !== "string") return null;
  const years = raw
    .split("/")
    .map((part) => Number(part.slice(0, 4)))
    .filter((y) => Number.isInteger(y) && y > 1850);
  if (years.length === 0) return null;
  return [h.taxYear - Math.max(...years), h.taxYear - Math.min(...years)];
}

// Form 8863 line 7: whether the refundable part is allowed. A person under 24 at the year's end
// cannot take it when ALL of these hold: at least one parent was alive at the year's end, there is no
// joint return (not knowing the status is not knowing that), and the person is under 18, or 18 with earned income under half of their support, or
// 18 to 23 with a full-time student's five calendar months and the same support test.
//   yes: allowed (24 or older, a joint return, or one of the other conditions is known to fail).
//   no: not allowed (every condition is known to hold).
//   unknown: something it turns on (age, the parent, the support, the student months) is not known:
//   the credit is then a range from "all nonrefundable" to "40% refundable" (Form 8863 line 7).
export function refundableAllowed(h: TaxHousehold, p: FederalParams): Tri {
  const a = p.aotc.value;
  const status = fact<string>(h, "filing.status").value;
  const notJoint: Tri = status === null ? "unknown" : triOf(status !== "married_joint");
  const parentAlive = triOf(fact<boolean>(h, "person.parent_alive").value);
  // What settles it at any age: a joint return, or no parent alive at the year's end.
  if (notJoint === "no" || parentAlive === "no") return "yes";
  const ages = agesAtYearEnd(h);
  if (!ages) return "unknown";
  const months = fact<number>(h, "person.full_time_student_months").value;
  const fullTime: Tri =
    typeof months === "number" ? triOf(months >= a.fullTimeStudentMonths) : "unknown";
  const earnedUnderHalf = triOf(fact<boolean>(h, "person.earned_under_half_support").value);
  // "yes" here means barred at this age.
  const barredAt = (age: number): Tri => {
    if (age >= a.refundableAgeCutoff) return "no";
    const byAge: Tri =
      age < a.adultAge
        ? "yes"
        : age === a.adultAge
          ? earnedUnderHalf
          : and(fullTime, earnedUnderHalf);
    return and(byAge, parentAlive, notJoint);
  };
  const verdicts: Tri[] = [];
  for (let age = ages[0]; age <= ages[1]; age += 1) verdicts.push(barredAt(age));
  if (verdicts.every((v) => v === "yes")) return "no";
  if (verdicts.every((v) => v === "no")) return "yes";
  return "unknown";
}

// The year's expenses and what the facts say about them, as a range in cents.
//  - Expenses told or read from a Form 1098-T (box 1) hold everything the school was paid, so the
//    tax-free scholarships (box 5) come off: one figure, or unknown until the scholarships are.
//  - A payment seen in the accounts was paid from the person's own money: a scholarship that paid
//    the school directly is not in it. One that was paid to the person instead (and then spent on the
//    school) is, so the scholarships told give the low end and the payment itself the high end.
type Expenses = Readonly<{
  paidCents: number | null;
  scholarshipsCents: number | null;
  // The high end of the adjusted expenses; null while it cannot be told.
  netCents: number | null;
  // The low end (the same as the high end except for a payment seen in the accounts).
  lowNetCents: number | null;
  fromAccounts: boolean;
}>;

function expensesOf(h: TaxHousehold): Expenses {
  const paid = fact<number>(h, "edu.qualified_expenses_paid");
  const sch = fact<number>(h, "edu.tax_free_scholarships");
  const paidCents = typeof paid.value === "number" ? paid.value : null;
  const scholarshipsCents = typeof sch.value === "number" ? sch.value : null;
  const fromAccounts = paid.origin === "transaction";
  if (paidCents === null)
    return { paidCents, scholarshipsCents, netCents: null, lowNetCents: null, fromAccounts };
  const net = scholarshipsCents === null ? null : Math.max(0, paidCents - scholarshipsCents);
  return {
    paidCents,
    scholarshipsCents,
    netCents: fromAccounts ? paidCents : net,
    lowNetCents: fromAccounts ? (net ?? paidCents) : net,
    fromAccounts,
  };
}

const EXPENSE_NEEDS: readonly Need[] = [
  key("edu.qualified_expenses_paid"),
  key("edu.tax_free_scholarships"),
];

// The income the phase-out reads: the first pass's AGI (a person who excludes foreign or Puerto
// Rico income would add it back; not built).
const magiOf = (x: RuleContext) => x.magiCents.cents;
// Joint when said so; when the status is not known the verdict is unknown and the figure is priced at
// the joint ranges (the highest it could be).
const isJoint = (h: TaxHousehold) => {
  const status = fact<string>(h, "filing.status").value;
  return status === "married_joint" || status === null;
};

// Someone else claims the student (the dependent's credit goes on that person's return, where the
// student's own income says nothing about the phase-out), the student claims themself, or Jane does
// not know yet.
function claimedBySomeone(h: TaxHousehold): boolean | null {
  const v = fact<string>(h, "filing.claimed_as_dependent").value;
  return v === "yes" ? true : v === "no" ? false : null;
}

// --- Conditions -----------------------------------------------------------------------------

const notMarriedSeparate: Condition = {
  id: "not_married_separate",
  text: "The education credits are not open to a person who files as married filing separately.",
  source: `${F8863} (Form 8863 instructions, who can claim)`,
  needs: [key("filing.status")],
  test: (h): Tri => {
    const status = fact<string>(h, "filing.status").value;
    return status === null ? "unknown" : triOf(status !== "married_separate");
  },
};

const dependentKnown: Condition = {
  id: "dependent_status_known",
  text: "Whether someone else lists the student as a dependent decides whose return the credit goes on.",
  source: `${P970} (Publication 970, who can claim a dependent's expenses)`,
  needs: [key("filing.claimed_as_dependent")],
  test: (h): Tri => (claimedBySomeone(h) === null ? "unknown" : "yes"),
};

const expensesKnown: Condition = {
  id: "expenses_paid",
  text: "The credits are figured on qualified tuition and fees paid, less tax-free scholarships.",
  source: `${P970} (Publication 970, adjusted qualified education expenses)`,
  needs: EXPENSE_NEEDS,
  test: (h): Tri => {
    const e = expensesOf(h);
    if (e.netCents === null) return "unknown";
    return triOf(e.netCents > 0);
  },
};

const underMagiEnd: Condition = {
  id: "income_under_limit",
  text: "The credits end at $90,000 of modified adjusted gross income ($180,000 for a joint return).",
  source: `${F8863} (Form 8863 lines 2 to 6)`,
  needs: [key("filing.status"), key("filing.claimed_as_dependent")],
  test: (h, p, x): Tri => {
    // The income of whoever claims a dependent is not seen: it settles nothing here.
    if (claimedBySomeone(h) === true) return "yes";
    if (claimedBySomeone(h) === null) return "unknown";
    // With no filing status the widest range is the joint one: past its end no status can qualify.
    if (fact<string>(h, "filing.status").value === null)
      return phaseShare(magiOf(x), rangeOf(p, true)) > 0 ? "unknown" : "no";
    return triOf(phaseShare(magiOf(x), rangeOf(p, isJoint(h))) > 0);
  },
};

const halfTime: Condition = {
  id: "half_time",
  text: "The American opportunity credit needs the student to be enrolled at least half time in a program toward a degree or certificate.",
  source: `${F8863} (Form 8863 Part III line 24)`,
  needs: [key("person.half_time"), key("person.degree_program")],
  test: (h): Tri => {
    const half = triOf(fact<boolean>(h, "person.half_time").value);
    if (half !== "yes") return half;
    // The answer that says "half time" names the program too (an undergraduate or a graduate
    // degree); half time with no program named is not enough (Form 8863 line 24).
    const program = fact<string>(h, "person.degree_program").value;
    return program === "undergrad" || program === "grad" ? "yes" : "unknown";
  },
};

const firstFourYears: Condition = {
  id: "first_four_years",
  text: "The American opportunity credit is only for the first four years of college.",
  source: `${F8863} (Form 8863 Part III lines 23 and 25)`,
  needs: [key("person.degree_program"), key("person.postsecondary_years_before")],
  test: (h, p): Tri => {
    const a = p.aotc.value;
    // A graduate program follows the first four years of college.
    if (fact<string>(h, "person.degree_program").value === "grad") return "no";
    const before = fact<number>(h, "person.postsecondary_years_before").value;
    if (typeof before !== "number") return "unknown";
    return triOf(before < a.firstYearsOfStudy);
  },
};

const claimedYears: Condition = {
  id: "claimed_years",
  text: "The American opportunity credit can be taken for four tax years per student.",
  source: `${F8863} (Form 8863 Part III line 23)`,
  needs: [key("person.aotc_years_claimed")],
  test: (h, p): Tri => {
    // Academic progress does not say how many years the credit was taken (a part-time student can
    // take it for four years with less than three years of credit): the count is asked for.
    const claimed = fact<number>(h, "person.aotc_years_claimed").value;
    return typeof claimed === "number" ? triOf(claimed < p.aotc.value.maxClaimYears) : "unknown";
  },
};

const ssnFlag: Condition = {
  id: "ssn_valid_for_work",
  text: "From 2026 an education credit needs a Social Security number valid for employment.",
  source: `${F8863} (Form 8863 (2026), Before you begin)`,
  needs: [key("person.ssn_valid_for_work")],
  // Missing: asked for (never the number itself, only whether it is valid for work). "No": out.
  // "Not sure" is a flag only (step T14): it does not stop the credit. Before 2026 it is not read.
  test: (h, p): Tri => {
    if (h.taxYear < p.aotc.value.ssnRequiredFromYear) return "yes";
    const valid = fact<string>(h, "person.ssn_valid_for_work").value;
    return valid === null ? "unknown" : valid === "no" ? "no" : "yes";
  },
};

const noFelonyDrug: Condition = {
  id: "no_felony_drug_conviction",
  text: "The American opportunity credit is not open to a student convicted of a felony for possessing or distributing a controlled substance.",
  source: `${F8863} (Form 8863 Part III line 26)`,
  needs: [],
  // Never asked: listed so the card can say it is a condition.
  test: (): Tri => "yes",
};

// Reads what Form 8863 line 7 turns on (age, full-time student months, filing status) so the
// verdict's fingerprint and trace carry them; it never says no and never waits: the refundable part
// only moves the range (`refundableAllowed`).
const refundablePart: Condition = {
  id: "refundable_part",
  text: "Up to 40% of the American opportunity credit is paid even with no tax owed, but not to most full-time students under 24.",
  source: `${F8863} (Form 8863 line 7)`,
  needs: [
    key("filing.status"),
    key("person.birth_date"),
    key("person.full_time_student_months"),
    key("person.parent_alive"),
    key("person.earned_under_half_support"),
  ],
  test: (h, p): Tri => {
    refundableAllowed(h, p);
    return "yes";
  },
};

const aotcConditions: readonly Condition[] = [
  notMarriedSeparate,
  halfTime,
  firstFourYears,
  claimedYears,
  dependentKnown,
  ssnFlag,
  expensesKnown,
  underMagiEnd,
  refundablePart,
  noFelonyDrug,
];

const aotcNeeds: readonly Need[] = [
  ...new Map(aotcConditions.flatMap((c) => c.needs).map((n) => [n.key, n])).values(),
];

// The lifetime credit is for the student who cannot take the American opportunity credit.
const aotcNotOpen: Condition = {
  id: "american_opportunity_not_open",
  text: "The same expenses go to the American opportunity credit when it is open, and it is worth more.",
  source: `${P970} (Publication 970, you cannot claim both credits for the same student)`,
  needs: aotcNeeds,
  test: (h, p, x): Tri => {
    const verdict = and(...aotcConditions.map((c) => c.test(h, p, x)));
    return verdict === "no" ? "yes" : verdict === "yes" ? "no" : "unknown";
  },
};

const llcConditions: readonly Condition[] = [
  notMarriedSeparate,
  ssnFlag,
  dependentKnown,
  expensesKnown,
  underMagiEnd,
  aotcNotOpen,
];

// --- Amounts --------------------------------------------------------------------------------

function educationFigure(
  id: string,
  ruleId: string,
  cents: number,
  formula: string,
  p: FederalParams,
  groups: readonly (keyof Pick<FederalParams, "education" | "aotc">)[],
  parts: readonly Figure[] = [],
): Figure {
  return figureOf(id, cents, formula, {
    params: groups.map((g) => paramRef(g, p.year, p[g].value, p[g])),
    ruleIds: [ruleId],
    parts,
  });
}

// The facts a credit's price turns on, as plain data on the amount, so a re-run of the estimate at
// another income (a what-if) prices the same credit again at that income (repriceEducation) with
// the same arithmetic, instead of keeping the amount priced at the original income.
type Pricing = Readonly<{
  credit: "aotc" | "llc";
  // The high end of the adjusted expenses, and the low end (they differ only for a payment seen in
  // the accounts while a scholarship is told).
  expensesCents: number;
  lowExpensesCents: number;
  joint: boolean;
  dependent: boolean;
  // Whether someone else may claim the student (not known yet): the other claimant's credit is
  // then the top of the range, never counted in the student's own.
  maybeDependent: boolean;
  // Form 8863 line 7: whether the refundable part is allowed (aotc).
  refund: Tri;
  // Whether this rule's credit is the one the expenses go to (llc: only when aotc is closed).
  applies: boolean;
}>;

type Priced = Pick<
  AmountResult,
  "lowCents" | "highCents" | "refundableCents" | "nonrefundableCents"
> &
  Readonly<{ share: number; creditCents: number }>;

function price(p: FederalParams, s: Pricing, magiCents: number): Priced {
  const mine = priceAt(p, s, s.dependent ? 0 : magiCents);
  if (!s.maybeDependent) return mine;
  // Not known whether someone else claims the student: the top of the range is their credit (their
  // income is not seen, so no phase-out), kept apart from what is counted for the student.
  const theirs = priceAt(p, s, 0);
  return theirs.highCents > mine.highCents
    ? {
        ...mine,
        highCents: theirs.highCents,
        refundableCents: theirs.refundableCents,
        nonrefundableCents: theirs.nonrefundableCents,
        creditCents: theirs.creditCents,
      }
    : mine;
}

// Someone else's return (a dependent's): their income sets the phase-out, so the whole credit is
// the top: the caller passes 0 for it.
function priceAt(p: FederalParams, s: Pricing, magi: number): Priced {
  if (s.credit === "llc") {
    const at = (expensesCents: number) =>
      s.applies ? llcAmounts(p, { expensesCents, magiCents: magi, joint: s.joint }) : null;
    const high = at(s.expensesCents);
    const low = at(s.lowExpensesCents);
    const cents = high?.creditCents ?? 0;
    return {
      lowCents: s.dependent ? 0 : (low?.creditCents ?? 0),
      highCents: cents,
      refundableCents: 0,
      nonrefundableCents: cents,
      share: high?.share ?? 1,
      creditCents: cents,
    };
  }
  const at = (expensesCents: number) =>
    aotcAmounts(p, {
      expensesCents,
      magiCents: magi,
      joint: s.joint,
      refundable: s.refund !== "no",
    });
  const full = at(s.expensesCents);
  const lowest = at(s.lowExpensesCents);
  // What is sure: the nonrefundable 60% when the refundable part is not settled, so money paid back
  // is only counted when Jane is sure of it (split credits count their refundable part past the
  // nonrefundable one).
  const low = s.refund === "unknown" ? lowest.nonrefundableCents : lowest.creditCents;
  return {
    lowCents: s.dependent ? 0 : low,
    highCents: full.creditCents,
    refundableCents: s.dependent ? 0 : full.refundableCents,
    nonrefundableCents: s.dependent ? full.creditCents : full.nonrefundableCents,
    share: full.share,
    creditCents: full.creditCents,
  };
}

// The figure of a priced credit with its arithmetic in words (the amount's `figure`, rebuilt when
// the credit is priced again at another income).
function figureFor(p: FederalParams, s: Pricing, now: Priced, magiCents: number): Figure {
  if (s.credit === "llc")
    return educationFigure(
      "credit.llc",
      "llc",
      now.creditCents,
      s.applies
        ? `LLC = 20% of up to the cost limit of ${s.expensesCents} cents (Form 8863 lines 11 and 12) x ${now.share} (lines 15 to 17) at AGI ${magiCents} = ${now.creditCents}`
        : "the same expenses may go to the American opportunity credit, so none here",
      p,
      ["education"],
    );
  return educationFigure(
    "credit.aotc",
    "aotc",
    now.creditCents,
    `AOTC on ${s.expensesCents} cents of adjusted expenses = 100% of the first and 25% of the next ` +
      `(Form 8863 lines 27 to 30) x ${now.share} (lines 4 to 6) at AGI ${magiCents} = ${now.creditCents}; ` +
      (s.refund === "no"
        ? "all nonrefundable (line 7: under 24, no joint return; a living parent and support under half)"
        : s.refund === "yes"
          ? "40% refundable (line 8)"
          : "40% refundable if line 7 does not bar it (not known yet)"),
    p,
    ["education", "aotc"],
  );
}

const repricingOf = (s: Pricing): NonNullable<AmountResult["repricing"]> => ({ ...s });

// The same credit at another AGI (a what-if's), from the plain data the amount carries. Pure; the
// result keeps everything but the cents.
export function repriceEducation(
  p: FederalParams,
  amount: AmountResult,
  magiCents: number,
): AmountResult {
  const s = amount.repricing as unknown as Pricing | undefined;
  if (!s) return amount;
  const now = price(p, s, magiCents);
  return {
    ...amount,
    figure: figureFor(p, s, now, magiCents),
    lowCents: now.lowCents,
    highCents: now.highCents,
    ...(s.credit === "aotc"
      ? { refundableCents: now.refundableCents, nonrefundableCents: now.nonrefundableCents }
      : {}),
  };
}

function aotcAmount(h: TaxHousehold, p: FederalParams, x: RuleContext): AmountResult {
  const e = expensesOf(h);
  const spec: Pricing = {
    credit: "aotc",
    expensesCents: e.netCents ?? e.paidCents ?? 0,
    lowExpensesCents: e.lowNetCents ?? e.netCents ?? e.paidCents ?? 0,
    joint: isJoint(h),
    dependent: claimedBySomeone(h) === true,
    maybeDependent: claimedBySomeone(h) === null,
    refund: refundableAllowed(h, p),
    applies: true,
  };
  const now = price(p, spec, magiOf(x));
  return {
    figure: figureFor(p, spec, now, magiOf(x)),
    lowCents: now.lowCents,
    highCents: now.highCents,
    refundableCents: now.refundableCents,
    nonrefundableCents: now.nonrefundableCents,
    claimant: spec.dependent ? "claiming_person" : "self",
    repricing: repricingOf(spec),
  };
}

function llcAmount(h: TaxHousehold, p: FederalParams, x: RuleContext): AmountResult {
  const e = expensesOf(h);
  const spec: Pricing = {
    credit: "llc",
    expensesCents: e.netCents ?? e.paidCents ?? 0,
    lowExpensesCents: e.lowNetCents ?? e.netCents ?? e.paidCents ?? 0,
    joint: isJoint(h),
    dependent: claimedBySomeone(h) === true,
    maybeDependent: claimedBySomeone(h) === null,
    refund: "no",
    // While the American opportunity credit may still apply, the expenses belong to it.
    applies: and(...aotcConditions.map((c) => c.test(h, p, x))) === "no",
  };
  const now = price(p, spec, magiOf(x));
  return {
    figure: figureFor(p, spec, now, magiOf(x)),
    lowCents: now.lowCents,
    highCents: now.highCents,
    claimant: spec.dependent ? "claiming_person" : "self",
    repricing: repricingOf(spec),
  };
}

// Whether the household has any expenses at all: without them neither credit has an amount to price.
const hasExpenses = (h: TaxHousehold): boolean => expensesOf(h).paidCents !== null;

// --- The rules ------------------------------------------------------------------------------

export const AOTC_RULE: TaxRule = {
  id: "aotc",
  name: "the American opportunity credit",
  version: 1,
  jurisdiction: "US",
  years: [2025, 2026, 2027],
  kind: "credit_split",
  residentOnly: true,
  topic: "education_credit",
  order: 300,
  conditions: aotcConditions,
  // The scholarships (Form 1098-T box 5) are also asked for when only the accounts' payments are known:
  // the figure holds without them but can only go down.
  amountNeeds: [key("edu.tax_free_scholarships")],
  amount: aotcAmount,
  excludes: ["llc"],
  assumes:
    "the student was not convicted of a felony for possessing or distributing a controlled substance, which Jane does not ask",
  relevant: hasExpenses,
  citation: { title: "IRS Form 8863 instructions", url: F8863 },
};

export const LLC_RULE: TaxRule = {
  id: "llc",
  name: "the lifetime learning credit",
  version: 1,
  jurisdiction: "US",
  years: [2025, 2026, 2027],
  kind: "credit_nonrefundable",
  residentOnly: true,
  // The same card as `aotc`: at most one of the two ever has a verdict worth a card (they exclude
  // each other), so the person is never shown two cards for one education credit.
  topic: "education_credit",
  order: 310,
  conditions: llcConditions,
  amountNeeds: [key("edu.tax_free_scholarships")],
  amount: llcAmount,
  excludes: ["aotc"],
  relevant: hasExpenses,
  citation: { title: "IRS Publication 970", url: P970 },
};

export const EDUCATION_RULES: readonly TaxRule[] = [AOTC_RULE, LLC_RULE];
