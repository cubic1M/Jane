import { LARGE_CHARGE_MEDIAN_MULTIPLE, LARGE_CHARGE_MIN_CENTS } from "@/config/detection/alerts";
import { SPENDING_DETECTOR_RATES as S } from "@/config/detectors-spending";
import { LOCAL_RENT } from "@/config/renting";
import { CARD_VS_CASH, CREDIT_START } from "@/config/student-money";
import { PROMO_FLAT_CENTS, PROMO_MIN_CHARGES, PRICE_RISE_WINDOW_DAYS } from "@/config/price-rises";
import { cushionSpendCents } from "@/detectors/helpers";
import { SAMPLE_TODAY } from "@/profile/sample";
import { addDays } from "@/lib/dates";
import { addMonths } from "./change";
import { type Have, account, built, line, monthly } from "./built";
import type { DetectorPerson } from "./people-kit";

// Gate 1, round 3a: people for the spending, bills and cash cards: a low balance, a month over
// budget, cash that could clear a card, a rent rise, a credit file not started, an intro price
// ending and a seasonal energy bill. Every figure at a line comes from its config (src/config), so a
// changed threshold moves the person.

type MadeSet = { fires?: readonly DetectorPerson[]; silent?: readonly DetectorPerson[] };

const CHECK = (cents: number) => account("chk", "checking", cents);
const RENT = "RENT_AND_UTILITIES_RENT";

// One charge a month for as many months as there are amounts, the newest `from` days ago.
const amounts = (
  list: readonly number[],
  description: string,
  pfc: string,
  from = 5,
  accountId = "chk",
) =>
  list.map((cents, i) => ({
    ...line(accountId, from, cents, description, pfc),
    date: addMonths(addDays(SAMPLE_TODAY, -from), -(list.length - 1 - i)),
  }));

// ---- safe_to_spend:low_balance: cash under a month of regular bills ----------------------------

const BILL = 150_000;
const bills = (pfc = RENT, text = "OAKWOOD APARTMENTS RENT") =>
  monthly("chk", 4, BILL, text, pfc, 3);
const cashAnd = (cents: number, rows = bills()): Have => ({
  accounts: [CHECK(cents)],
  transactions: rows,
});
const belowBills = Math.ceil(BILL * S.lowBalanceShare) - 1;

const LOW_BALANCE: MadeSet = {
  fires: [
    built("Cash under a month of bills", "$400 in checking, a $1,500 rent", () => cashAnd(40_000)),
    built("Overdrawn", "below zero, with a rent to pay", () => cashAnd(-12_000), ["remove"]),
    built("A cent under a month of bills", "one cent below the line", () => cashAnd(belowBills)),
    // Matching fix 4 (walker 12-02 on 53af98e): below zero is a fact worth the card with no bills of its own.
    // The overdrawn balance, not the charges, makes the card: taking the charges away leaves it.
    built(
      "Overdrawn with no regular bills",
      "below zero, one-off charges only",
      () => ({
        accounts: [CHECK(-33_500)],
        transactions: [
          line("chk", 9, 1_717, "QQ STATIONERY 31"),
          line("chk", 40, 2_264, "QQ CAFE 7"),
        ],
      }),
      ["remove"],
    ),
    built(
      "Overdrawn with only a card payment regular",
      "a card payment is no bill of its own",
      () => cashAnd(-5_000, bills("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "CHASE CARD PAYMENT")),
      ["remove"],
    ),
  ],
  silent: [
    // A rent on the 1st, read on the 1st: one rent in the month (Dec 1 to Dec 31), not two (Dec 1 and Jan 1).
    built(
      "Cash covers the one rent in the month",
      "rent on the 1st, today the 1st, $2,000 against $1,600",
      () => ({
        accounts: [CHECK(200_000)],
        today: "2026-12-01",
        transactions: ["06", "07", "08", "09", "10", "11"].map((m) => ({
          date: `2026-${m}-01`,
          amountCents: 160_000,
          description: "AVALON RENT",
          pfc: RENT,
          accountId: "chk",
        })),
      }),
    ),
    built("A balance of zero with no regular bills", "zero is not below zero", () => ({
      accounts: [CHECK(0)],
      transactions: [line("chk", 9, 4_317, "ZZ HARDWARE 0101")],
    })),
    built("Exactly a month of bills", "at the line, not under it", () =>
      cashAnd(Math.ceil(BILL * S.lowBalanceShare)),
    ),
    built("Plenty of cash", "ten months of bills in checking", () => cashAnd(BILL * 10)),
    built("No regular bills", "one-off charges only, so nothing to compare", () => ({
      accounts: [CHECK(10_000)],
      transactions: [line("chk", 9, 4_317, "ZZ HARDWARE 0101"), line("chk", 40, 2_864, "ZZ SHOP")],
    })),
    built("No balance on file", "an unknown balance is not an empty one", () => ({
      accounts: [{ ...CHECK(0), balanceKnown: false }],
      transactions: bills(),
    })),
    built("Only card payments are regular", "a card payment is not a bill of its own", () =>
      cashAnd(10_000, bills("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "CHASE CARD PAYMENT")),
    ),
    built("Only transfers are regular", "money moved between the person's own accounts", () =>
      cashAnd(10_000, bills("TRANSFER_OUT_ACCOUNT_TRANSFER", "TRANSFER TO SAVINGS")),
    ),
  ],
};

// ---- spending:budget_overrun: last month well over the usual -----------------------------------

const thisMonth = SAMPLE_TODAY.slice(0, 7);
// A charge on the 10th of a month `back` months before this one.
const inMonth = (back: number, cents: number, text: string, pfc: string, day = 10) => ({
  ...line("chk", 0, cents, text, pfc),
  date: `${addMonths(`${thisMonth}-01`, -back).slice(0, 8)}${String(day).padStart(2, "0")}`,
});
// A month's spending as three charges that add to `total`.
const spread = (back: number, total: number, text: string, pfc: string) => {
  const a = Math.floor(total / 3);
  return [
    inMonth(back, a, `${text} 1`, pfc, 8),
    inMonth(back, a, `${text} 2`, pfc, 12),
    inMonth(back, total - 2 * a, `${text} 3`, pfc, 20),
  ];
};
const DINING = "FOOD_AND_DRINK_RESTAURANT";
// The cents last month must reach: the share over the usual, and at least the minimum more.
const needed = (avg: number) =>
  Math.max(Math.ceil(avg * (1 + S.budgetOverrunShare)), avg + S.budgetOverrunMinCents);
const overrun = (avg: number, now: number, text = "RESTAURANT", pfc = DINING): Have => ({
  accounts: [CHECK(500_000)],
  transactions: [
    ...spread(4, avg, text, pfc),
    ...spread(3, avg, text, pfc),
    ...spread(2, avg, text, pfc),
    ...spread(1, now, text, pfc),
  ],
});

const BUDGET_OVERRUN: MadeSet = {
  fires: [
    built("Dining out 40% over", "last month at the share and the minimum", () =>
      overrun(60_000, needed(60_000)),
    ),
    built("Groceries well over", "last month far above the usual", () =>
      overrun(90_000, needed(90_000) + 30_000, "GROCER", "FOOD_AND_DRINK_GROCERIES"),
    ),
  ],
  silent: [
    built("A cent under the line", "one cent short of what counts as over", () =>
      overrun(60_000, needed(60_000) - 1),
    ),
    built("Over by share but not by dollars", "a big share of a small usual", () => {
      const avg = Math.floor((S.budgetOverrunMinCents - 1) / S.budgetOverrunShare);
      return overrun(avg, Math.ceil(avg * (1 + S.budgetOverrunShare)));
    }),
    built("Rent that rose", "housing is outside the budget cards", () =>
      overrun(100_000, 200_000, "OAKWOOD APARTMENTS RENT", RENT),
    ),
    built("Only one earlier month", "too little history for a usual", () => ({
      accounts: [CHECK(500_000)],
      transactions: [
        ...spread(2, 60_000, "RESTAURANT", DINING),
        ...spread(1, 120_000, "RESTAURANT", DINING),
      ],
    })),
    built("One laptop last month", "a one-off big purchase is not a month running over", () => {
      const laptop = Math.max(LARGE_CHARGE_MIN_CENTS, 10_000 * LARGE_CHARGE_MEDIAN_MULTIPLE) + 1;
      const shop = "GENERAL_MERCHANDISE_ELECTRONICS";
      return {
        accounts: [CHECK(500_000)],
        transactions: [
          ...spread(4, 30_000, "STORE", shop),
          ...spread(3, 30_000, "STORE", shop),
          ...spread(2, 30_000, "STORE", shop),
          ...spread(1, 30_000, "STORE", shop),
          inMonth(1, laptop, "BEST BUY LAPTOP", shop, 25),
        ],
      };
    }),
  ],
};

// ---- debt:card_from_cash: cash beyond a month's spending would clear the card ------------------

const interest = (accountId = "card", ago = 10) =>
  monthly(accountId, 4, 6_500, "PURCHASE INTEREST CHARGE", "BANK_FEES_INTEREST_CHARGE", ago);
const cardAnd = (
  cashCents: number,
  owed: number,
  rows: Have["transactions"] = interest(),
): Have => ({
  accounts: [CHECK(cashCents), account("card", "credit card", owed, { limitCents: 5_000_000 })],
  transactions: rows,
});
// What the detector keeps back: a month's spending, never less than the floor.
const keepOf = (rows: Have["transactions"]) =>
  Math.max(
    CARD_VS_CASH.keepFloorCents,
    cushionSpendCents({
      today: SAMPLE_TODAY,
      transactions: built("probe", "", () => cardAnd(0, 0, rows)).data().transactions,
    }),
  );
const keep = keepOf(interest());

const CARD_FROM_CASH: MadeSet = {
  fires: [
    built("Cash clears the whole card", "cash beyond the month kept covers $1,000 owed", () =>
      cardAnd(keep + 100_000, 100_000),
    ),
    built("Cash clears the least worth paying", "exactly the smallest payment that counts", () =>
      cardAnd(keep + CARD_VS_CASH.minClearCents, 300_000),
    ),
  ],
  silent: [
    built("A cent under the smallest payment", "one cent short of what counts", () =>
      cardAnd(keep + CARD_VS_CASH.minClearCents - 1, 300_000),
    ),
    built("No interest charged", "a card paid off each month costs nothing", () =>
      cardAnd(keep + 100_000, 100_000, []),
    ),
    built("Interest only long ago", "the last charge is past the 120 days read", () =>
      cardAnd(keep + 100_000, 100_000, [
        line("card", 130, 6_500, "PURCHASE INTEREST CHARGE", "BANK_FEES_INTEREST_CHARGE"),
        line("chk", 8, 1_200, "SAFEWAY 0123", "FOOD_AND_DRINK_GROCERIES"),
      ]),
    ),
    built("Two cards, only part paid", "which card gets the payment is not known", () => ({
      accounts: [
        CHECK(keep + CARD_VS_CASH.minClearCents + 50_000),
        account("card", "credit card", 300_000, { limitCents: 5_000_000 }),
        account("card2", "credit card", 200_000, { limitCents: 5_000_000 }),
      ],
      transactions: interest(),
    })),
    built("No card at all", "nothing to pay down", () => ({
      accounts: [CHECK(900_000)],
      transactions: [line("chk", 8, 1_200, "SAFEWAY 0123", "FOOD_AND_DRINK_GROCERIES")],
    })),
  ],
};

// ---- debt:rent_increase: a rent well past the usual yearly rise ---------------------------------

const before = 150_000;
// Rent paid four times at `before`, then once, the latest, at `latest`.
const rentThen = (latest: number, pfc = RENT, text = "OAKWOOD APARTMENTS RENT"): Have => ({
  accounts: [CHECK(300_000)],
  transactions: [
    ...[93, 63, 33].map((ago) => line("chk", ago, before, text, pfc)),
    ...[123].map((ago) => line("chk", ago, before, text, pfc)),
    line("chk", 3, latest, text, pfc),
  ],
});
const rise = (cents: number) => Math.round(((cents - before) / before) * 10_000);
// The smallest rent that is askAboveBps over, and the largest one that is not.
const atLine = (() => {
  let n = before;
  while (rise(n) < LOCAL_RENT.askAboveBps) n++;
  return n;
})();

const RENT_INCREASE: MadeSet = {
  fires: [
    built("Rent up exactly at the line", "the smallest rise worth asking about", () =>
      rentThen(atLine),
    ),
    built("Rent up a sixth", "a rise far past the usual", () => rentThen(before + before / 6)),
  ],
  silent: [
    built("Rent a cent under the line", "one cent below the rise worth asking about", () =>
      rentThen(atLine - 1),
    ),
    built("Rent that did not change", "nothing to ask about", () => rentThen(before)),
    built("Rent that fell", "cheaper, not dearer", () => rentThen(before - 10_000)),
    built("One rent payment only", "no earlier rent to compare", () => ({
      accounts: [CHECK(300_000)],
      transactions: [line("chk", 3, 200_000, "OAKWOOD APARTMENTS RENT", RENT)],
    })),
    built("A mortgage that rose", "an owner's payment is not rent", () =>
      rentThen(before * 2, "LOAN_PAYMENTS_MORTGAGE_PAYMENT", "WELLS FARGO HOME MORTGAGE"),
    ),
  ],
};

// ---- debt:credit_file_start: a young person with no card or loan in view ------------------------

const groceries = (months: number) =>
  monthly("chk", months, 4_000, "SAFEWAY 0123", "FOOD_AND_DRINK_GROCERIES", 3);
const youngCash = (more: Partial<Have> = {}): Have => ({
  accounts: [CHECK(120_000)],
  transactions: groceries(6),
  told: { enrollment: "undergrad" },
  ...more,
});

const CREDIT_FILE_START: MadeSet = {
  fires: [
    built("A student with only a checking account", "months of charges, no card or loan", () =>
      youngCash(),
    ),
    built("A twenty-two-year-old, enrollment not said", "young by age, cash accounts only", () =>
      youngCash({ told: { age: 22 } }),
    ),
  ],
  silent: [
    built("A student with a credit card", "a card account is a file", () =>
      youngCash({
        accounts: [CHECK(120_000), account("card", "credit card", 20_000, { limitCents: 100_000 })],
      }),
    ),
    built("A student paying a card by name", "a payment to a card, from checking", () =>
      youngCash({
        transactions: [
          ...groceries(6),
          line("chk", 12, 5_000, "CAPITAL ONE CRCARDPMT", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"),
        ],
      }),
    ),
    built("A student with a few days of data", "not enough to say no card is seen", () =>
      youngCash({
        transactions: [line("chk", CREDIT_START.minDays - 1, 4_000, "SAFEWAY 0123")],
      }),
    ),
    built("A forty-year-old", "past the age a first file is expected", () =>
      youngCash({ told: { age: 40 } }),
    ),
    built("A student with a loan on file", "a loan is a file", () =>
      youngCash({
        accounts: [CHECK(120_000), account("sl", "student", 900_000)],
      }),
    ),
  ],
};

// ---- price_rises:promo_ending: an intro price about to end -------------------------------------

const INTERNET = "RENT_AND_UTILITIES_INTERNET_AND_CABLE";
const PHONE = "RENT_AND_UTILITIES_TELEPHONE";
// Older charges, so the data began well before the bill did.
const HISTORY = [line("chk", 400, 4_000, "SAFEWAY 0123", "FOOD_AND_DRINK_GROCERIES")];
// A flat bill, the newest 3 days ago, `n` months of it: with 11 the first is ten months back, so a
// twelve-month intro price ends inside the window.
const bill = (n: number, text: string, pfc: string, cents = 6_000): Have => ({
  accounts: [CHECK(300_000)],
  transactions: [...HISTORY, ...monthly("chk", n, cents, text, pfc, 3)],
});
const PROMO_MONTHS_LEFT = Math.floor(PRICE_RISE_WINDOW_DAYS / 30);

const PROMO_ENDING: MadeSet = {
  fires: [
    built("A flat internet bill ten months on", "a twelve-month intro price ending in weeks", () =>
      bill(12 - PROMO_MONTHS_LEFT + 1, "COMCAST XFINITY 5521", INTERNET),
    ),
    built("A flat phone bill ten months on", "the same, on a phone plan", () =>
      bill(12 - PROMO_MONTHS_LEFT + 1, "VERIZON WIRELESS 0192", PHONE),
    ),
    built(
      "A bill that moved by exactly the flat limit",
      "within the cents counted as flat",
      () => ({
        accounts: [CHECK(300_000)],
        transactions: [
          ...HISTORY,
          ...amounts(
            [...Array(12 - PROMO_MONTHS_LEFT).fill(6_000), 6_000 + PROMO_FLAT_CENTS],
            "COMCAST XFINITY 5521",
            INTERNET,
            3,
          ),
        ],
      }),
    ),
  ],
  silent: [
    built(
      "A bill a cent past the flat limit",
      "the price moved, so it is not an intro price",
      () => ({
        accounts: [CHECK(300_000)],
        transactions: [
          ...HISTORY,
          ...amounts(
            [...Array(12 - PROMO_MONTHS_LEFT).fill(6_000), 6_000 + PROMO_FLAT_CENTS + 1],
            "COMCAST XFINITY 5521",
            INTERNET,
            3,
          ),
        ],
      }),
    ),
    built("Too few charges", "one short of the run an intro price needs", () => ({
      accounts: [CHECK(300_000)],
      transactions: [
        ...HISTORY,
        ...monthly("chk", PROMO_MIN_CHARGES - 1, 6_000, "COMCAST XFINITY 5521", INTERNET, 3),
      ],
    })),
    built(
      "An internet bill six months old",
      "its intro price ends months away, outside the window",
      () => bill(6, "COMCAST XFINITY 5521", INTERNET),
    ),
    built("A new customer with no earlier history", "the bill is the first thing seen", () => ({
      accounts: [CHECK(300_000)],
      transactions: monthly(
        "chk",
        12 - PROMO_MONTHS_LEFT + 1,
        6_000,
        "COMCAST XFINITY 5521",
        INTERNET,
        3,
      ),
    })),
    built("A gym with a flat fee", "not a bill that has an intro price", () =>
      bill(
        12 - PROMO_MONTHS_LEFT + 1,
        "PLANET FITNESS 0418",
        "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS",
      ),
    ),
  ],
};

// ---- cost:budget_billing: a gas or electric bill that swings with the seasons ------------------

const ENERGY = "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY";
// A year of bills at `base` with one winter month at `base` times the swing.
const seasonal = (n: number, base: number, peak: number, text = "PG&E 0042"): Have => ({
  accounts: [CHECK(300_000)],
  transactions: amounts([...Array(n - 1).fill(base), peak], text, ENERGY, 5),
});
// A base big enough that the biggest month is the minimum jump above the average.
const base =
  Math.ceil(
    (S.budgetBillingMinJumpCents * S.budgetBillingMonthsMin) /
      ((S.budgetBillingMonthsMin - 1) * (S.budgetBillingSwingRatio - 1)),
  ) + 100;
const peakAt = base * S.budgetBillingSwingRatio;

const BUDGET_BILLING: MadeSet = {
  fires: [
    built(
      "Nine months and a doubled winter bill",
      "the months, the ratio and the jump all met",
      () => seasonal(S.budgetBillingMonthsMin, base, peakAt),
    ),
    built("A year with a tripled winter bill", "a larger swing over more months", () =>
      seasonal(12, base, base * (S.budgetBillingSwingRatio + 1), "CON EDISON 7731"),
    ),
  ],
  silent: [
    built("One month short", "too few months to see a season", () =>
      seasonal(S.budgetBillingMonthsMin - 1, base, peakAt),
    ),
    built("A swing a cent under the ratio", "the biggest month is not double the smallest", () =>
      seasonal(12, base, peakAt - 1),
    ),
    built("A swing too small in dollars", "double, but only dollars apart", () =>
      seasonal(12, 1_000, 2_000),
    ),
    built("A flat bill", "the same every month", () => seasonal(12, base, base)),
    built("A water bill that swings", "not a gas or electric bill", () => ({
      accounts: [CHECK(300_000)],
      transactions: amounts(
        [...Array(11).fill(base), peakAt],
        "CITY WATER 0042",
        "RENT_AND_UTILITIES_WATER",
        5,
      ),
    })),
  ],
};

export const MADE_SPENDING_BILLS: Readonly<Record<string, MadeSet>> = {
  "safe_to_spend:low_balance": LOW_BALANCE,
  "spending:budget_overrun": BUDGET_OVERRUN,
  "debt:card_from_cash": CARD_FROM_CASH,
  "debt:rent_increase": RENT_INCREASE,
  "debt:credit_file_start": CREDIT_FILE_START,
  "price_rises:promo_ending": PROMO_ENDING,
  "cost:budget_billing": BUDGET_BILLING,
};
