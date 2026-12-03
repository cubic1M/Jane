import { describe, expect, it } from "vitest";
import { FORECAST_DAYS } from "@/config/detection";
import {
  billsNextMonth,
  forecastAccounts,
  monthAheadEnd,
  type Expected,
} from "@/detection/forecast";
import { detectionInputOf } from "@/detectors/recurring-source";
import type { ProfileInput } from "@/profile/build";
import { account, built } from "@/traps/__fixtures__/built";
import { comingUpRows } from "@/lib/coming-up";
import { billsThrough } from "./bills-through";
import { FigureLedger } from "./figure-ledger";

// Live spot check b3e60fa, Q6: the chat said "$539.00 in bills before Dec 15" without saying whose.
// /bills listed $621.48 for those days: $539.00 was the one checking account's, $621.48 every
// account's. The plain total is the Bills page's (every account, with its day); one account's is
// said only with its name and the day; the ledger refuses the bare account total.

const NOW = new Date("2026-12-02T12:00:00Z");
const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const sum = (rows: readonly { amountCents: number }[]) =>
  rows.reduce((n, r) => n + r.amountCents, 0);
const GENERAL = "GENERAL_SERVICES_OTHER_GENERAL_SERVICES";
const MONTHS = ["2026-08", "2026-09", "2026-10", "2026-11"];

type Tx = ProfileInput["transactions"][number];
const on = (acct: string, day: string, cents: number, name: string, pfc = GENERAL): Tx[] =>
  MONTHS.map((m) => ({
    accountId: acct,
    date: `${m}-${day}`,
    amountCents: cents,
    description: name,
    pfc,
  }));
const person = (
  accounts: ReturnType<typeof account>[],
  transactions: Tx[],
  today = "2026-12-02",
) => ({
  ...built("p", "p", () => ({ accounts })).data(),
  today,
  transactions,
});

const CHK = "Demo Checking";
const CARD = "Demo Credit Card";
// By hand, today Dec 2: Demo Checking pays rent $1,180.00 (Dec 2), Credit Acceptance $396.00 (Dec 5)
// and Verizon $58.00 (Dec 8) = $1,634.00. The card pays Planet Fitness $49.00 (Dec 4), Netflix $15.49
// (Dec 6) and Hulu $17.99 (Dec 9) = $82.48. Through Dec 9 the Bills page adds to $1,716.48.
const ONE_ACCOUNT = () =>
  person(
    [account(CHK, "checking", 20_000)],
    [
      ...on(CHK, "02", 118_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT"),
      ...on(CHK, "08", 5_800, "VERIZON WIRELESS"),
    ],
  );
const TWO_ACCOUNTS = () =>
  person(
    [account(CHK, "checking", 20_000), account(CARD, "credit card", 0)],
    [
      ...on(CHK, "02", 118_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT"),
      ...on(CHK, "05", 39_600, "CREDIT ACCEPTANCE"),
      ...on(CHK, "08", 5_800, "VERIZON WIRELESS"),
      ...on(CARD, "04", 4_900, "PLANET FITNESS"),
      ...on(CARD, "06", 1_549, "NETFLIX"),
      ...on(CARD, "09", 1_799, "HULU"),
    ],
  );
// A bill whose account Jane has no record of: it is on the Bills page and in no account's own total.
const NO_ACCOUNT = () =>
  person(
    [account(CHK, "checking", 20_000)],
    [
      ...on(CHK, "02", 118_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT"),
      ...on("unknown", "06", 4_900, "PLANET FITNESS"),
    ],
  );

// What the tool returns for the account that dips, and the ledger that has read it.
function forecastOf(data: ProfileInput, accountName = CHK) {
  const input = detectionInputOf(data);
  const onBills = billsNextMonth(input);
  const f = forecastAccounts(input, FORECAST_DAYS).find((a) => a.accountName === accountName)!;
  const names = new Map(input.accounts.map((a) => [a.id, a.name]));
  const said = billsThrough(f, onBills, monthAheadEnd(input.asOf), money, names);
  const ledger = new FigureLedger({ realAccount: true });
  ledger.addToolResult(JSON.stringify({ accounts: [{ account: f.accountName, ...said }] }));
  const through = said.billsThrough;
  const mine = onBills.filter((b) => b.accountId === f.accountId && b.date <= through);
  const all = onBills.filter((b) => b.date <= through);
  return { input, said, ledger, mine, all, through, name: f.accountName };
}
const kinds = (ledger: FigureLedger, answer: string) =>
  ledger.problems(answer, NOW).map((p) => p.kind);

describe("the tool's plain bills figure is the Bills page's", () => {
  it("two accounts with bills on both: every account's total, and the account's own named", () => {
    const { said, mine, all } = forecastOf(TWO_ACCOUNTS());
    expect(sum(mine)).toBe(163_400);
    expect(sum(all)).toBe(171_648);
    expect(said.bills).toMatchObject({
      from: "every account",
      count: all.length,
      total: "$1,716.48",
    });
    expect(said.billsFromThisAccount).toMatchObject({
      account: CHK,
      count: mine.length,
      total: "$1,634.00",
    });
    expect(said.billsFromThisAccount?.note).toContain(`from ${CHK} through`);
    // The rows say whose each is.
    expect(said.bills.rows.map((r) => r.paidFrom)).toContain(CARD);
    expect(said.billsNote).toContain("$1,716.48 in bills through");
    expect(said.billsNote).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("one account: one total, nothing to label, nothing refused", () => {
    const { said, ledger } = forecastOf(ONE_ACCOUNT());
    expect(said.billsFromThisAccount).toBeUndefined();
    expect(said.bills.total).toBe("$1,238.00");
    expect(kinds(ledger, "You have $1,238.00 in bills through Dec 8.")).toEqual([]);
    // The day is still asked of the plain total.
    expect(kinds(ledger, "You have $1,238.00 in bills coming up.")).toEqual(["bills_total_no_day"]);
  });

  it("a bill with no account: in every account's total only, and the rows say so", () => {
    const { said, mine, all } = forecastOf(NO_ACCOUNT());
    expect(sum(all)).toBeGreaterThan(sum(mine));
    expect(said.bills.total).toBe(money(sum(all)));
    expect(said.billsFromThisAccount?.total).toBe(money(sum(mine)));
    expect(said.bills.rows.map((r) => r.paidFrom)).toContain("an account Jane can't tell");
  });

  it("a bill the tool cannot place (accountId null) is in every account's total only", () => {
    const rows: Expected[] = [
      { merchant: "Rent", date: "2026-12-02", amountCents: 118_000, accountId: "chk" },
      { merchant: "Gym", date: "2026-12-04", amountCents: 4_900, accountId: null },
    ];
    const said = billsThrough(
      { accountId: "chk", accountName: CHK, lowest: { date: "2026-12-14", balanceCents: -1 } },
      rows,
      "2027-01-02",
      money,
      new Map([["chk", CHK]]),
    );
    expect(said.bills.total).toBe("$1,229.00");
    expect(said.billsFromThisAccount?.total).toBe("$1,180.00");
    expect(said.bills.rows[1].paidFrom).toBe("an account Jane can't tell");
  });

  it("reconciles with the Bills page and with Home's coming-up rows for the same days", () => {
    const { input, said, all, through } = forecastOf(TWO_ACCOUNTS());
    const home = comingUpRows(input, []).filter((r) => r.bill && r.date <= through);
    expect(home.reduce((n, r) => n + (r.billCents ?? r.amountCents ?? 0), 0)).toBe(sum(all));
    expect(said.bills.total).toBe(money(home.reduce((n, r) => n + (r.amountCents ?? 0), 0)));
    expect(home.length).toBe(said.bills.count);
  });
});

describe("the ledger refuses an account's total said bare", () => {
  const two = forecastOf(TWO_ACCOUNTS());
  const ACC = "$1,634.00";
  const ALL = "$1,716.48";
  const refused = (text: string) => kinds(two.ledger, text);

  const MUST_REFUSE = [
    // The account's total with no account.
    `You have ${ACC} in bills before Dec 9.`,
    `${ACC} in bills due before Dec 9.`,
    `Your checking holds $38.20, with ${ACC} in bills due before Dec 9.`,
    `There are ${ACC} in bills coming up through Dec 9.`,
    `Bills through Dec 9 come to ${ACC}.`,
    `${ACC} of bills are due by Dec 9.`,
    `I count ${ACC} in bills before Dec 9, 2026.`,
    `Your bills before Dec 9 add up to ${ACC}.`,
    `Bills before then: ${ACC}, through Dec 9.`,
    `Expect ${ACC} in bills on Dec 9.`,
    `**${ACC}** in bills through Dec 9.`,
    `- ${ACC} in bills through Dec 9`,
    // The account's total named for the wrong account.
    `${ACC} in bills from ${CARD} through Dec 9.`,
    `${ACC} in bills from your credit card through Dec 9.`,
    `${ACC} in bills from Demo Savings through Dec 9.`,
    // The account's total with its account and no day.
    `${ACC} in bills from ${CHK}.`,
    `You owe ${ACC} in bills from ${CHK} before the dip.`,
    `${ACC} in bills from your checking account are coming.`,
    // The every-account total with no day.
    `${ALL} in bills coming up.`,
    `You have ${ALL} in bills.`,
    `Your bills add up to ${ALL}.`,
    `${ALL} in bills before then.`,
    `Bills come to ${ALL} across every account.`,
    `There is ${ALL} of bills ahead of you.`,
    `Total bills: ${ALL}.`,
    `**${ALL}** in bills.`,
    // The totals said in a longer answer, one sentence at a time.
    `Your checking will dip. ${ACC} in bills are due before Dec 9.`,
    `You're short. Bills before Dec 9 come to ${ACC}, and your pay is later.`,
    `Heads up: ${ALL} in bills are coming.`,
    `Bills (${ACC}) are due before Dec 9.`,
    `I see ${ACC} in bills through Dec 9 and ${ALL} in bills.`,
    `${ACC} in bills through Dec 9, from a card.`,
    `Looking at bills, ${ACC} leaves before Dec 9.`,
    `The bills before Dec 9 total ${ACC}.`,
    `In bills you owe ${ACC} by Dec 9.`,
    `${ACC} in upcoming bills, due Dec 9.`,
    `${ACC} worth of bills, Dec 9.`,
    `It is ${ACC} in bills due before Dec 9: rent, a loan and Verizon.`,
    `Before Dec 9: ${ACC} in bills.`,
    `${ALL} in bills this month.`,
    `${ALL} in bills, soonest first.`,
    `Bills total ${ALL}, and checking holds $38.20.`,
  ];
  it.each(MUST_REFUSE)("refuses: %s", (text) => {
    expect(
      refused(text).some((k) => k === "bills_total_unlabelled" || k === "bills_total_no_day"),
    ).toBe(true);
  });

  const MUST_PASS = [
    // The every-account total, with its day.
    `${ALL} in bills through Dec 9.`,
    `You have ${ALL} in bills due before Dec 9.`,
    `Bills through Dec 9 come to ${ALL}.`,
    `${ALL} in bills are due by Dec 9, across every account.`,
    `Your bills before Dec 9 add up to ${ALL}.`,
    `Bills come to ${ALL} through Dec 9, from every account.`,
    `There is ${ALL} of bills due from today through Dec 9.`,
    `Today's bills and the next week's come to ${ALL} (through Dec 9).`,
    // The account's total, named, with its day.
    `${ACC} in bills from ${CHK} through Dec 9.`,
    `${ACC} in bills from Demo Checking before Dec 9.`,
    `Your checking pays ${ACC} in bills before Dec 9.`,
    `From checking, ${ACC} in bills are due by Dec 9.`,
    `Demo Checking pays ${ACC} in bills through Dec 9, and the card pays the rest.`,
    `${ALL} in bills through Dec 9, ${ACC} of it from ${CHK}.`,
    `${ACC} in bills from this checking account through Dec 9.`,
    // Not a bills total.
    "You have 6 bills through Dec 9.",
    "There are 3 bills from Demo Checking before Dec 9.",
    "Rent is $1,180.00 on Dec 2.",
    "Credit Acceptance is $396.00 on Dec 5.",
    "Your checking holds $38.20.",
    "Demo Checking is projected to go negative around Dec 9.",
    "That is about $540 in bills from checking through Dec 9.",
    "About $1,720 in bills through Dec 9.",
    "Verizon, $58.00, is due Dec 8.",
    `${ACC} is what Demo Checking pays out through Dec 9.`,
    `${ACC} in bills through Dec 9 is what checking pays.`,
    `Your lowest point is -$500.80.`,
    "The next bill is Netflix on Dec 6.",
    "You have no bills before Dec 9.",
    "Bills are due on the 2nd, 5th and 8th.",
    "I can't see which account Hulu is paid from.",
    "Your bills are lower than last month.",
    "Pay arrives Dec 15: $2,450.00.",
    "Planet Fitness $49.00, Netflix $15.49 and Hulu $17.99 are on the card.",
    `${ALL} a month is what you pay across everything on Dec 9.`,
    `That is ${ACC} from ${CHK} through Dec 9.`,
    "Five bills come out before Dec 9.",
    "Rent is the biggest of your bills at $1,180.00.",
    "Your cash covers about 3.1 months of bills.",
    "Bills before Dec 9: rent, Credit Acceptance, Planet Fitness, Verizon, Netflix and Hulu.",
    "Total spending last month was $2,100.00.",
    "$1,000.00 would cover your bills for a while.",
    "The $82.48 on the card is subscriptions.",
    "You pay $15.49 a month for Netflix on Dec 6.",
  ];
  it.each(MUST_PASS)("lets through: %s", (text) => {
    expect(refused(text)).toEqual([]);
  });

  it("a refused answer is told why, in words Claude can act on", () => {
    const [problem] = two.ledger.problems(`You have ${ACC} in bills before Dec 9.`, NOW);
    expect(problem.kind).toBe("bills_total_unlabelled");
    expect(problem.why).toContain(`only ${CHK}'s bills, not the Bills page's total`);
  });

  it("a person with no account totals is never refused for a bills figure", () => {
    const bare = new FigureLedger({ realAccount: true });
    expect(bare.problems(`You have ${ACC} in bills.`, NOW)).toEqual([]);
  });
});

describe("the same on the person's own day across a month end and the year end (3 pm and 7 pm Pacific)", () => {
  it.each(["2026-10-31", "2026-11-30", "2026-12-31", "2027-01-01"])("%s", (today) => {
    for (const clock of ["T22:00:00Z", "T02:00:00Z"]) {
      // The person's own day is the data's today, whatever the clock says.
      const data = { ...TWO_ACCOUNTS(), today };
      const { said, all, mine, ledger } = forecastOf(data);
      const label = `${today}${clock}`;
      expect(said.bills.total, label).toBe(money(sum(all)));
      expect(said.bills.count, label).toBe(all.length);
      if (said.billsFromThisAccount) {
        expect(said.billsFromThisAccount.total, label).toBe(money(sum(mine)));
        // The bare figure is refused and the labelled one passes, on every day.
        expect(
          kinds(
            ledger,
            `${said.billsFromThisAccount.total} in bills before ${said.bills.through}.`,
          ),
          label,
        ).toContain("bills_total_unlabelled");
        expect(
          kinds(
            ledger,
            `${said.billsFromThisAccount.total} in bills from ${CHK} through ${said.bills.through}.`,
          ),
          label,
        ).toEqual([]);
      }
      expect(
        kinds(ledger, `${said.bills.total} in bills through ${said.bills.through}.`),
        label,
      ).toEqual([]);
    }
  });
});
