import { DEBT_DETECTOR_RATES as D } from "@/config/detectors-debt";
import { TROUBLE_DEBT_MONTHS } from "@/config/profile";
import { DETECTOR_RATES as R } from "@/config/detectors";
import { AUTHORIZED_USER } from "@/config/family-credit";
import { GRACE_ENDING } from "@/config/student-money";
import { FED_AUTOPAY } from "@/config/student-loans";
import { addDays } from "@/lib/dates";
import { SAMPLE_TODAY } from "@/profile/sample";
import { buildProfile } from "@/profile/build";
import { monthlySpendCents } from "@/detectors/helpers";
import type { ProfileLiability } from "@/profile/build";
import { type Have, account, built, line, monthly, paychecks } from "./built";
import { NOT_COLLECTORS, WASTE } from "./collector-names";
import type { DetectorPerson } from "./people-kit";

// Gate 1, round 2a: people for the loan and debt cards that read a loan, a co-signed debt or a
// payment line. Every figure at a line is built from its config (src/config/detectors-debt.ts and
// the others), so a changed threshold moves the person.

type MadeSet = { fires?: readonly DetectorPerson[]; silent?: readonly DetectorPerson[] };

const PAY = 400_000;
const CHECK = account("chk", "checking", 500_000);

// The monthly income the profile reads from $4,000 paychecks, so a share is built from what the
// detector will see and not from what it should be.
const income = (() => {
  let cached: number | null = null;
  return () => {
    if (cached === null) {
      const has: Have = { accounts: [CHECK], transactions: paychecks("chk", PAY) };
      const p = built("income", "", () => has).data();
      const v = buildProfile(p).facts.monthly_income.value;
      cached = typeof v === "number" ? v : 0;
    }
    return cached;
  };
})();

const CAR = "LOAN_PAYMENTS_CAR_PAYMENT";
const carLoan = (paymentCents: number, count: number, balance = 1_800_000): Have => ({
  accounts: [CHECK, account("car", "auto", balance)],
  transactions: [
    ...paychecks("chk", PAY),
    ...monthly("chk", count, paymentCents, "TOYOTA FINANCIAL PMT", CAR),
  ],
});
const atShare = () => Math.ceil(income() * D.autoPaymentShare);

const dealer = (balance: number, daysAgo: number, cents: number, text: string): Have => ({
  accounts: [CHECK, account("car", "auto", balance)],
  transactions: [line("chk", daysAgo, cents, text)],
});

const collector = (cents: number, text: string, pfc: string | null = null): Have => ({
  accounts: [CHECK],
  transactions: [line("chk", 20, cents, text, pfc)],
});

// A mortgage with the cash beyond what is kept built exactly: the spend and the cash the detector
// reads, plus or minus a cent.
const mortgage = (opts: { aprBps: number; balance: number; extraCash: number }): Have => {
  const spending = monthly("chk", 6, 300_000, "SAFEWAY 0123", "FOOD_AND_DRINK_GROCERIES", 3);
  const base: Have = {
    accounts: [CHECK, account("home", "mortgage", opts.balance)],
    liabilities: [
      {
        accountId: "home",
        kind: "mortgage",
        aprBps: opts.aprBps,
        hasPmi: false,
        payoffDate: null,
      },
    ],
    transactions: spending,
  };
  const probe = built("m", "", () => base).data();
  const spend = monthlySpendCents(probe, buildProfile(probe).months);
  return {
    ...base,
    accounts: [
      account("chk", "checking", spend * R.idleMonthsKept + opts.extraCash),
      account("home", "mortgage", opts.balance),
    ],
  };
};

// A student loan the bank reports: its name, plan and status as Plaid gives them.
const loan = (more: Partial<ProfileLiability>, balance = 3_000_000): Have => ({
  accounts: [CHECK, account("sl", "student", balance)],
  liabilities: [
    { accountId: "sl", kind: "student", aprBps: 600, hasPmi: null, payoffDate: null, ...more },
  ],
});
const grace = (daysLeft: number, status = "in grace", balance = 3_000_000): Have =>
  loan({ loanStatus: status, loanStatusEndDate: addDays(SAMPLE_TODAY, daysLeft) }, balance);
const SAVE = "saving on a valuable education";
const DIRECT = { description: "Direct Unsubsidized", repaymentPlan: "standard" };

// Cards owing a number of months of pay, with interest charged: the debt trouble rule's own line.
const owing = (cents: number, interest = true): Have => ({
  accounts: [CHECK, account("card", "credit card", cents, { limitCents: 5_000_000 })],
  transactions: [
    ...paychecks("chk", PAY),
    ...(interest
      ? monthly("card", 4, 6_500, "PURCHASE INTEREST CHARGE", "BANK_FEES_INTEREST_CHARGE", 10)
      : []),
  ],
});
const troubleLine = () => income() * TROUBLE_DEBT_MONTHS;

const advance = (text: string, repay: number): Have => ({
  accounts: [CHECK],
  transactions: [line("chk", 40, -30_000, text), line("chk", 26, repay, text)],
});

const student = (opts: {
  employer: string;
  balance: number;
  monthlyCents: number;
  payments: number;
}): Have => ({
  accounts: [CHECK, account("sl", "student", opts.balance)],
  transactions: [
    ...paychecks("chk", PAY, opts.employer),
    ...monthly(
      "chk",
      opts.payments,
      opts.monthlyCents,
      "STUDENT LOAN PAYMENT",
      "LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT",
    ),
  ],
});

const kidAndCard = (balance: number, limit: number | undefined, helped = 0, kid = true): Have => ({
  accounts: [CHECK, account("card", "credit card", balance, { limitCents: limit })],
  transactions: kid
    ? [line("chk", 20, 90_000, "BRIGHT HORIZONS DAYCARE", "GENERAL_SERVICES_CHILDCARE")]
    : [],
  familyCredit: { helped, cosignedOwedCents: 0, cosignedMissed: 0 },
});

const cosigned = (owed: number, missed: number, helped = 0): Have => ({
  accounts: [CHECK],
  familyCredit: { helped, cosignedOwedCents: owed, cosignedMissed: missed },
});

const RAW: Readonly<Record<string, MadeSet>> = {
  "debt:auto_refinance": {
    fires: [
      built("A car payment at the share line", "exactly the share of income the card reads", () =>
        carLoan(atShare(), D.autoPaymentsMin),
      ),
      built("A car payment over a third of pay", "a heavy payment, a year of them", () =>
        carLoan(Math.round(income() * 0.34), 12),
      ),
    ],
    silent: [
      built("A cent under the share", "one cent below the share of income", () =>
        carLoan(atShare() - 1, D.autoPaymentsMin),
      ),
      built("One payment short of the count", "too few payments to call it a habit", () =>
        carLoan(atShare(), D.autoPaymentsMin - 1),
      ),
      built("A car loan already paid off", "payments seen, nothing owed", () =>
        carLoan(atShare(), D.autoPaymentsMin, 0),
      ),
      built("A car payment and no pay in sight", "no income to read a share against", () => ({
        accounts: [CHECK, account("car", "auto", 1_800_000)],
        transactions: monthly("chk", D.autoPaymentsMin, 60_000, "TOYOTA FINANCIAL PMT", CAR),
      })),
    ],
  },
  "debt:car_addons": {
    fires: [
      built("GAP cover bought at the dealer", "$600 for GAP a few months ago, car loan open", () =>
        dealer(1_800_000, 120, 60_000, "DEALER GAP COVER"),
      ),
      built("An extended warranty", "$1,800 for a warranty last month", () =>
        dealer(1_800_000, 40, 180_000, "EXTENDED WARRANTY DEALER FINANCE"),
      ),
    ],
    silent: [
      built("A cent under the add-on minimum", "below the size an add-on is read at", () =>
        dealer(1_800_000, 120, D.addonMinCents - 1, "DEALER GAP COVER"),
      ),
      built("A warranty and no car loan", "nothing owed on a car", () =>
        dealer(0, 40, 180_000, "EXTENDED WARRANTY DEALER FINANCE"),
      ),
      built("A GAP cover refunded", "money in, not an add-on paid", () =>
        dealer(1_800_000, 40, -60_000, "DEALER GAP COVER REFUND"),
      ),
      built("A warranty already run out", "five years on, nothing left to refund", () =>
        dealer(1_800_000, 2_000, 180_000, "EXTENDED WARRANTY DEALER FINANCE"),
      ),
    ],
  },
  "debt:credit_report_errors": {
    fires: [
      built("A payment to Portfolio Recovery", "a named collector paid", () =>
        collector(15_000, "PORTFOLIO RECOVERY ASSOC"),
      ),
      built("A payment to Midland Credit", "another named collector paid", () =>
        collector(8_000, "MIDLAND CREDIT MGMT"),
      ),
      built("A named collector with a shop word", "a shop word never silences a named agency", () =>
        collector(7_500, "PORTFOLIO RECOVERY ASSOC FURNITURE PMT"),
      ),
      ...[
        "TRANSWORLD COLLECTION CO",
        "PROFESSIONAL COLLECTION CONSULTANTS",
        "NATIONAL COLLECTION SYSTEMS",
        "AMERICAN COLLECTION CORP",
        "XYZ COLLECTION LLC",
        "ABC COLLECTION SVCS",
      ].map((n) =>
        built(`A payment to ${n}`, "a real agency by its business name", () => collector(7_500, n)),
      ),
    ],
    silent: [
      built("A collector's refund", "money in, not a payment", () =>
        collector(-15_000, "PORTFOLIO RECOVERY ASSOC"),
      ),
      built("A museum collection membership", "the word collection, not a collector", () =>
        collector(9_500, "FRICK COLLECTION MEMBERSHIP"),
      ),
      ...NOT_COLLECTORS.flatMap(([n, pfc]) => [
        built(`A payment to ${n}`, "a hauler, shop or toll road, filed as the bank files it", () =>
          collector(3_800, n, pfc),
        ),
        built(
          `A payment to ${n}, no category`,
          "the thing-word before collection keeps it silent",
          () => collector(3_800, n),
        ),
      ]),
      built(
        "A collector's name on a utilities line",
        "words never beat the line's own category",
        () => collector(3_800, "TRANSWORLD COLLECTION CO", WASTE),
      ),
      built("No collector at all", "an ordinary charge", () =>
        collector(15_000, "TRADER JOES 0114"),
      ),
    ],
  },
  "debt:mortgage_extra": {
    fires: [
      built(
        "6% mortgage and cash to spare",
        "cash exactly at the line beyond the months kept",
        () =>
          mortgage({ aprBps: 600, balance: 30_000_000, extraCash: D.mortgageExtraMinExcessCents }),
      ),
      built("A 7% mortgage with far more cash", "twice the line", () =>
        mortgage({
          aprBps: 700,
          balance: 30_000_000,
          extraCash: D.mortgageExtraMinExcessCents * 2,
        }),
      ),
    ],
    silent: [
      built("A cent short of the cash line", "one cent under the spare cash", () =>
        mortgage({
          aprBps: 600,
          balance: 30_000_000,
          extraCash: D.mortgageExtraMinExcessCents - 1,
        }),
      ),
      built("A rate one point under", "a mortgage below the rate line", () =>
        mortgage({
          aprBps: D.mortgageExtraMinBps - 1,
          balance: 30_000_000,
          extraCash: D.mortgageExtraMinExcessCents,
        }),
      ),
      built("A small mortgage left", "less owed than the spare cash line", () =>
        mortgage({
          aprBps: 600,
          balance: D.mortgageExtraMinExcessCents - 1,
          extraCash: D.mortgageExtraMinExcessCents * 2,
        }),
      ),
    ],
  },
  "debt:student_forgiveness": {
    fires: [
      built(
        "A teacher with a big balance",
        "a school district pays, 120 payments leave a rest",
        () =>
          student({
            employer: "SPRINGFIELD SCHOOL DISTRICT PAYROLL",
            balance: 4_000_000,
            monthlyCents: 20_000,
            payments: D.studentPaymentsMin,
          }),
      ),
      built("A county worker with a big balance", "a county pays, 120 payments leave a rest", () =>
        student({
          employer: "COUNTY OF ALAMEDA PAYROLL",
          balance: 9_000_000,
          monthlyCents: 30_000,
          payments: 8,
        }),
      ),
      built("A public advocate's office", "a government office with public in its name", () =>
        student({
          employer: "PUBLIC ADVOCATE OFFICE",
          balance: 4_000_000,
          monthlyCents: 20_000,
          payments: 8,
        }),
      ),
    ],
    silent: [
      built(
        "A public radio station",
        "a non-profit a name cannot show: no card by name alone",
        () =>
          student({
            employer: "NATIONAL PUBLIC RADIO",
            balance: 4_000_000,
            monthlyCents: 20_000,
            payments: 8,
          }),
      ),
      built("A private employer", "no public-service job", () =>
        student({
          employer: "ACME CORP PAYROLL",
          balance: 4_000_000,
          monthlyCents: 20_000,
          payments: 8,
        }),
      ),
      built("One payment short", "too few payments to read", () =>
        student({
          employer: "SPRINGFIELD SCHOOL DISTRICT PAYROLL",
          balance: 4_000_000,
          monthlyCents: 20_000,
          payments: D.studentPaymentsMin - 1,
        }),
      ),
      built("Nothing left after 120 payments", "the balance 120 payments clear exactly", () =>
        student({
          employer: "SPRINGFIELD SCHOOL DISTRICT PAYROLL",
          balance: 20_000 * D.pslfPayments,
          monthlyCents: 20_000,
          payments: 8,
        }),
      ),
      built("A storage company's payroll", "the word public in a private name", () =>
        student({
          employer: "PUBLIC STORAGE PAYROLL",
          balance: 4_000_000,
          monthlyCents: 20_000,
          payments: 8,
        }),
      ),
    ],
  },
  "debt:cosign_risk": {
    fires: [
      built("A co-signed $8,000 loan", "something owed on a loan they co-signed", () =>
        cosigned(800_000, 0),
      ),
      built("A co-signed loan with a missed payment", "a loan they co-signed fell behind", () =>
        cosigned(800_000, 1),
      ),
    ],
    silent: [
      built("Nothing co-signed", "no family credit at all", () => ({ accounts: [CHECK] })),
      built("A co-signed loan paid off", "co-signed, nothing owed", () => cosigned(0, 0)),
      built("An authorized user only", "helped someone, no loan co-signed", () =>
        cosigned(0, 0, 1),
      ),
    ],
  },
  "debt:family_credit": {
    fires: [
      built("A parent with a low-use card", "a child and a card at 10% of its limit", () =>
        kidAndCard(100_000, 1_000_000),
      ),
      built("A card just under the line", "one cent under the safe use", () =>
        kidAndCard(Math.ceil(1_000_000 * AUTHORIZED_USER.safeUtilisation) - 1, 1_000_000),
      ),
    ],
    silent: [
      built("A card exactly at the line", "30% used is not under 30%", () =>
        kidAndCard(1_000_000 * AUTHORIZED_USER.safeUtilisation, 1_000_000),
      ),
      built("A child already added", "they already helped someone", () =>
        kidAndCard(100_000, 1_000_000, 1),
      ),
      built("No children", "a low-use card and no child", () =>
        kidAndCard(100_000, 1_000_000, 0, false),
      ),
      built("A card with no limit known", "use cannot be worked out", () =>
        kidAndCard(100_000, undefined),
      ),
    ],
  },
  "debt:grace_ending": {
    fires: [
      built("Grace ends in a month", "a loan in grace, ending inside the window", () => grace(30)),
      built(
        "Grace ends on the last day of the window",
        "exactly the days ahead the card looks",
        () => grace(GRACE_ENDING.aheadDays),
      ),
    ],
    silent: [
      built("Grace ends a day past the window", "one day too far ahead", () =>
        grace(GRACE_ENDING.aheadDays + 1),
      ),
      built("Grace ended yesterday", "past, not coming", () => grace(-1)),
      built("A loan already being repaid", "no grace period any more", () =>
        grace(30, "repayment"),
      ),
      built("A grace loan with nothing owed", "paid off before the end", () =>
        grace(30, "in grace", 0),
      ),
    ],
  },
  "debt:student_save_ending": {
    fires: [
      built("A SAVE loan paying $50 a month", "Standard would ask far more than now", () =>
        loan({ repaymentPlan: SAVE, minimumCents: 5_000, loanStatus: "repayment" }),
      ),
      built(
        "A SAVE loan with no payment reported",
        "the plan choice is due, the rise unknown",
        () => loan({ repaymentPlan: SAVE, minimumCents: null, loanStatus: "repayment" }),
      ),
    ],
    silent: [
      built("A loan on Standard already", "not the plan that ended", () =>
        loan({ repaymentPlan: "standard", minimumCents: 5_000, loanStatus: "repayment" }),
      ),
      built("A SAVE loan paid in full", "nothing left to choose", () =>
        loan({ repaymentPlan: SAVE, minimumCents: 5_000, loanStatus: "paid in full" }),
      ),
      built("A SAVE loan that already costs more than Standard", "no rise to flag", () =>
        loan({ repaymentPlan: SAVE, minimumCents: 500_000, loanStatus: "repayment" }),
      ),
      built("A SAVE loan with nothing owed", "a zero balance", () =>
        loan({ repaymentPlan: SAVE, minimumCents: 5_000, loanStatus: "repayment" }, 0),
      ),
    ],
  },
  "debt:student_autopay": {
    fires: [
      built("A Direct loan being repaid", "a federal loan, repaying, after the cut-off date", () =>
        loan({ ...DIRECT, originationDate: "2019-09-01", loanStatus: "repayment" }),
      ),
      built("Three Nelnet payments and no loan on file", "a federal servicer paid lately", () => ({
        accounts: [CHECK],
        transactions: monthly("chk", 3, 25_000, "NELNET PAYMENT", null, 8),
      })),
    ],
    silent: [
      built("A loan first paid out a day too early", "before the day the cut starts", () =>
        loan({
          ...DIRECT,
          originationDate: addDays(FED_AUTOPAY.disbursedFrom, -1),
          loanStatus: "repayment",
        }),
      ),
      built("A Direct loan in forbearance", "nothing is being repaid", () =>
        loan({ ...DIRECT, originationDate: "2019-09-01", loanStatus: "forbearance" }),
      ),
      built("A private loan", "not a federal Direct Loan", () =>
        loan({ description: "Smart Option", repaymentPlan: "other", loanStatus: "repayment" }),
      ),
      built("Nelnet payments already on autopay", "the line says autopay", () => ({
        accounts: [CHECK],
        transactions: monthly("chk", 3, 25_000, "NELNET AUTOPAY PAYMENT", null, 8),
      })),
      built("One Nelnet payment", "once is not a habit", () => ({
        accounts: [CHECK],
        transactions: [line("chk", 8, 25_000, "NELNET PAYMENT")],
      })),
    ],
  },
  "debt:debt_plan": {
    fires: [
      built("Cards at exactly three months of pay", "card debt at the line, interest charged", () =>
        owing(troubleLine()),
      ),
      built("Cards at five months of pay", "well over the line, interest charged", () =>
        owing(income() * 5),
      ),
    ],
    silent: [
      built("A cent under three months of pay", "not in trouble yet", () =>
        owing(troubleLine() - 1),
      ),
      built("Over the line with no interest charged", "nothing for a biggest-interest plan", () =>
        owing(troubleLine(), false),
      ),
      built("Debt and no pay seen", "no income to judge trouble by", () => ({
        accounts: [CHECK, account("card", "credit card", 2_000_000)],
        transactions: monthly(
          "card",
          4,
          6_500,
          "PURCHASE INTEREST CHARGE",
          "BANK_FEES_INTEREST_CHARGE",
        ),
      })),
    ],
  },
  "debt:hardship_plan": {
    fires: [
      built("Cards at exactly three months of pay", "card debt at the line", () =>
        owing(troubleLine(), false),
      ),
      built("A payday loan repaid again and again", "repayments past the share of pay", () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", PAY),
          ...monthly("chk", 12, 90_000, "ADVANCE AMERICA", "LOAN_PAYMENTS_CASH_ADVANCES", 3),
        ],
      })),
    ],
    silent: [
      built("A cent under three months of pay", "not in trouble yet", () =>
        owing(troubleLine() - 1, false),
      ),
      built("A card paid in full each month", "no debt on it", () => owing(0, false)),
      built("Debt and no pay seen", "no income to judge trouble by", () => ({
        accounts: [CHECK, account("card", "credit card", 2_000_000)],
        transactions: [],
      })),
    ],
  },
  "debt:high_cost_loans": {
    fires: [
      built("A payday loan and its repayment", "$300 in, $345 back", () =>
        advance("ADVANCE AMERICA", 34_500),
      ),
      built("A title loan and its repayment", "a title lender repaid with a fee", () =>
        advance("TITLEMAX", 36_000),
      ),
    ],
    silent: [
      built("A payday loan paid back with no fee", "$300 in, $300 back", () =>
        advance("ADVANCE AMERICA", 30_000),
      ),
      built("An overdraft fee", "its own card, not a loan", () => ({
        accounts: [CHECK],
        transactions: [line("chk", 20, 3_400, "OVERDRAFT FEE", "BANK_FEES_OVERDRAFT_FEES")],
      })),
      built("A card cash advance", "its own card, not a payday loan", () => ({
        accounts: [CHECK, account("card", "credit card", 20_000)],
        transactions: [line("card", 12, 20_000, "CASH ADVANCE ATM")],
      })),
    ],
  },
};

// The generic changes that do not apply: these cards rest on a loan or family record or on the
// clock (the autopay deadline, a SAVE loan's federal plan brings it too), not on charges alone.
const SKIPS: Readonly<Record<string, NonNullable<DetectorPerson["skips"]>>> = {
  "debt:cosign_risk": ["remove"],
  "debt:grace_ending": ["remove"],
  "debt:student_save_ending": ["remove", "shift"],
  "debt:student_autopay": ["remove", "shift"],
};
export const MADE_DEBT: Readonly<Record<string, MadeSet>> = Object.fromEntries(
  Object.entries(RAW).map(([key, set]) => [
    key,
    SKIPS[key] ? { ...set, fires: set.fires?.map((p) => ({ ...p, skips: SKIPS[key] })) } : set,
  ]),
);
