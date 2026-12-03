import { describe, expect, it } from "vitest";
import { PEOPLE } from "@/config/people";
import { billsNextMonth, forecastAccounts, monthAheadEnd } from "@/detection/forecast";
import { detectionInputOf } from "@/detectors/recurring-source";
import type { Deadline } from "@/insights/deadlines";
import { comingUp, isBillRow, type ComingUpRow } from "@/insights/coming-up";
import { FORECAST_DAYS } from "@/config/detection";
import { COMING_UP_DRAWN } from "@/config/home";
import { inputFor } from "@/profile/sample";
import type { ProfileInput } from "@/profile/build";
import { account, built } from "@/traps/__fixtures__/built";
import { comingUpRows } from "@/lib/coming-up";
import { comingUpBlock } from "./block-data";
import { drawBlock } from "./blocks";
import { billsThrough } from "./bills-through";
import { costlyBorrowingToolOutput } from "./debt-tool-outputs";
import { comingUpReply } from "./replies";

// Live spot check 246ee8d (walker, Dec 2): the chat said "$1,719.00 in bills coming before then"
// where /bills lists $1,801.48 for the same days (the three subscriptions are paid from a card, and
// the dip was on checking); "one cash advance cost $14.93" (a fee plus interest Jane worked out)
// was on no page; "coming up" added deadlines to the bills it totalled.

const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const sum = (rows: readonly { amountCents: number }[]) =>
  rows.reduce((n, r) => n + r.amountCents, 0);
const INTENT = { kind: "coming_up", days: null } as Parameters<typeof comingUpReply>[0];

describe("1. a bills total is the rows /bills lists for the same days, and says whose", () => {
  // Rent and a loan from checking, three subscriptions from a card; checking dips.
  const data = (): ProfileInput => {
    const tx = (
      account: string,
      day: string,
      cents: number,
      name: string,
      pfc: string,
    ): ProfileInput["transactions"][number] => ({
      accountId: account,
      date: day,
      amountCents: cents,
      description: name,
      pfc,
    });
    const GENERAL = "GENERAL_SERVICES_OTHER_GENERAL_SERVICES";
    const months = ["2026-08", "2026-09", "2026-10", "2026-11"];
    const on = (day: string, acct: string, cents: number, name: string, pfc = GENERAL) =>
      months.map((m) => tx(acct, `${m}-${day}`, cents, name, pfc));
    return {
      ...built("dip", "dip", () => ({
        accounts: [account("chk", "checking", 20_000), account("card", "credit card", 0)],
      })).data(),
      today: "2026-12-02",
      transactions: [
        ...on("02", "chk", 118_000, "ACME APARTMENTS RENT", "RENT_AND_UTILITIES_RENT"),
        ...on("05", "chk", 39_600, "CREDIT ACCEPTANCE", GENERAL),
        ...on("08", "chk", 5_800, "VERIZON WIRELESS", GENERAL),
        ...on("04", "card", 4_900, "PLANET FITNESS", GENERAL),
        ...on("06", "card", 1_549, "NETFLIX", GENERAL),
        ...on("09", "card", 1_799, "HULU", GENERAL),
      ],
    };
  };

  it("names the account's bills and every account's, each as the Bills page adds them", () => {
    const input = detectionInputOf(data());
    const onBills = billsNextMonth(input);
    const checking = forecastAccounts(input, FORECAST_DAYS).find((f) => f.accountId === "chk")!;
    const said = billsThrough(checking, onBills, monthAheadEnd(input.asOf), money);
    const through = said.billsThrough;
    const mine = onBills.filter((b) => b.accountId === "chk" && b.date <= through);
    const all = onBills.filter((b) => b.date <= through);
    // The plain figure is the Bills page's (every account); one account's has its name and day.
    expect(said.bills).toMatchObject({
      from: "every account",
      count: all.length,
      total: money(sum(all)),
    });
    expect(said.billsFromThisAccount).toMatchObject({
      account: checking.accountName,
      count: mine.length,
      total: money(sum(mine)),
    });
    // The card's bills are on /bills and not in checking's: the two figures differ by them.
    expect(sum(all)).toBeGreaterThan(sum(mine));
    expect(said.billsNote).toContain(`${money(sum(mine))}, is said only as "from `);
    expect(said.billsNote).toContain(`${money(sum(all))} in bills through`);
    // The days are said as the pages say them.
    expect(said.billsNote).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("holds for every sample person: both figures are sums of /bills' rows through that day", () => {
    let checked = 0;
    for (const { id } of PEOPLE) {
      const input = detectionInputOf(inputFor(id));
      const onBills = billsNextMonth(input);
      const end = monthAheadEnd(input.asOf);
      for (const f of forecastAccounts(input, FORECAST_DAYS)) {
        const said = billsThrough(f, onBills, end, money);
        const through = f.lowest.date < end ? f.lowest.date : end;
        expect(said.billsThrough, id).toBe(through);
        const mine = onBills.filter((b) => b.accountId === f.accountId && b.date <= through);
        const all = onBills.filter((b) => b.date <= through);
        expect(said.bills.total, id).toBe(money(sum(all)));
        expect(said.bills.rows.length, id).toBe(all.length);
        // One account's own figure is there only when it differs from the page's.
        if (sum(mine) === sum(all) && mine.length === all.length) {
          expect(said.billsFromThisAccount, id).toBeUndefined();
        } else {
          expect(said.billsFromThisAccount?.total, id).toBe(money(sum(mine)));
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe("2. a cost with an estimate in it says which part is which", () => {
  it("a cash advance's cost says it is a fee plus interest Jane worked out", () => {
    const out = costlyBorrowingToolOutput(
      {
        any: true,
        totalYearlyCents: 1_493,
        lastMonthCents: 0,
        cycle: false,
        advice: false,
        kinds: [
          {
            kind: "cash_advance",
            count: 1,
            costCents: 1_493,
            aprBps: 2_400,
            basis: "the fee plus interest from day one at 24%, over about 30 days",
            lastOn: "2026-10-30",
          },
          {
            kind: "overdraft",
            count: 3,
            costCents: 10_200,
            aprBps: null,
            basis: "each fee",
            lastOn: "2026-11-01",
          },
        ],
      } as never,
      money,
    );
    const [advance, overdraft] = out.kinds as Record<string, unknown>[];
    expect(advance.cost).toBe("$14.93");
    expect(advance.costIsAnEstimate).toBe(true);
    expect(String(advance.costNote)).toContain('say "about $14.93, a fee plus estimated interest"');
    // A kind whose cost is read straight from the statement carries no such note.
    expect(overdraft.costIsAnEstimate).toBeUndefined();
  });
});

describe("4. the coming-up answer counts the bills /bills lists and lists deadlines after them", () => {
  const bill = (day: string, label: string, cents: number, asOf = "2026-12-01"): ComingUpRow => ({
    key: `bill:${label}:${day}`,
    date: day,
    label,
    amountCents: cents,
    daysLeft: Math.round((Date.parse(day) - Date.parse(asOf)) / 86_400_000),
    href: "/bills",
    kind: "bill",
    bill: true,
  });
  const deadline = (
    day: string,
    label: string,
    cents: number | null,
    kind = "renewal",
  ): ComingUpRow => ({
    key: `deadline:${label}`,
    date: day,
    label,
    amountCents: cents,
    daysLeft: Math.round((Date.parse(day) - Date.parse("2026-12-01")) / 86_400_000),
    href: "/deadlines",
    kind: kind as ComingUpRow["kind"],
  });

  it("a renewal that is also a bill is not added twice; the total is the bills'", () => {
    const rows = [
      bill("2026-12-03", "GEICO", 14_200),
      bill("2026-12-05", "Credit card payment", 85_000),
      deadline("2026-12-09", "GEICO car insurance renews", 14_200),
      deadline("2026-12-10", "Card payment due", 7_200, "card_due" as string),
    ];
    const body = comingUpReply(INTENT, rows).body;
    expect(body).toContain("2 bills are coming up, $992.00 in all.");
    expect(body).not.toContain("$1,206.00");
    expect(body).not.toContain("4 things");
    // Listed after the bills, said not to be counted.
    expect(body).toMatch(
      /Deadlines, not counted above:\n- Dec 9 .*GEICO car insurance renews, \$142\.00/,
    );
  });

  it("nine bills and deadlines: 'and 2 more: see Bills' counts bills only", () => {
    const bills = Array.from({ length: 9 }, (_, i) =>
      bill(`2026-12-${String(2 + i).padStart(2, "0")}`, `Bill ${i + 1}`, 10_000),
    );
    const deadlines = [
      deadline("2026-12-20", "Passport renews", null),
      deadline("2026-12-21", "Trial ends", null),
    ];
    const body = comingUpReply(INTENT, [...bills, ...deadlines]).body;
    expect(body).toContain("9 bills are coming up, $900.00 in all.");
    expect(body.split("\n").filter((l) => l.startsWith("- Dec")).length).toBe(COMING_UP_DRAWN + 2);
    expect(body).toContain("- and 2 more: see Bills");
    expect(body).not.toContain("and 4 more");
    // The block says the same "and N more", of bills.
    const block = comingUpBlock([...bills, ...deadlines], "Coming up")!;
    expect(block.type === "timeline" && block.more).toBe(2);
    expect(drawBlock(block).alt).toContain("; and 2 more: see Bills.");
    expect(drawBlock(block).lines.at(-1)).toBe("and 2 more: see Bills");
  });

  it("deadlines past the drawn rows are on /deadlines and are never 'more' bills", () => {
    const bills = [bill("2026-12-02", "Rent", 100_000)];
    const deadlines = Array.from({ length: 9 }, (_, i) =>
      deadline(`2026-12-${String(10 + i).padStart(2, "0")}`, `Deadline ${i}`, null),
    );
    const block = comingUpBlock([...bills, ...deadlines], "Coming up")!;
    expect(block.type === "timeline" && block.more).toBeUndefined();
    expect(comingUpReply(INTENT, [...bills, ...deadlines]).body).not.toContain("more: see Bills");
  });

  it("only deadlines: they are listed with no total of money owed", () => {
    const body = comingUpReply(INTENT, [
      deadline("2026-12-09", "GEICO car insurance renews", 14_200),
      deadline("2026-12-12", "Passport renews", null),
    ]).body;
    expect(body.split("\n")[0]).toBe("2 things are coming up.");
    expect(body).not.toContain("in all");
  });

  it("without deadlines the answer is the old one, word for word", () => {
    const rows = [bill("2026-12-03", "Rent", 140_000), bill("2026-12-05", "Netflix", 1_549)];
    expect(comingUpReply(INTENT, rows).body.split("\n")[0]).toBe(
      "2 things are coming up, $1,415.49 in all.",
    );
  });

  it("a deadline that took a bill's place counts as that bill, at the bill's amount", () => {
    const bills = [{ merchant: "Netflix", date: "2026-12-09", amountCents: 1_549 }];
    const deadlines: Deadline[] = [
      {
        key: "renew:netflix",
        title: "Netflix renews",
        date: "2026-12-09",
        kind: "renewal",
        source: "transactions",
        amountCents: 1_999,
        href: null,
        detail: null,
      } as unknown as Deadline,
    ];
    const rows = comingUp(bills, deadlines, "2026-12-01", { days: 31 });
    expect(rows).toHaveLength(1);
    expect(isBillRow(rows[0])).toBe(true);
    expect(comingUpReply(INTENT, rows).body).toContain("1 thing is coming up, $15.49 in all.");
  });

  it("agrees with /bills for every sample person, deadlines or not", () => {
    for (const { id } of PEOPLE) {
      const input = detectionInputOf(inputFor(id));
      const rows = comingUpRows(input, []);
      const listed = billsNextMonth(input);
      const said =
        /^(\d+) (?:things?|bills?) (?:is|are) coming up(?:, (\$[\d,]+\.\d{2}) in all)?\./.exec(
          comingUpReply(INTENT, rows).body,
        );
      if (listed.length === 0) continue;
      expect(Number(said?.[1]), id).toBe(listed.length);
      expect(said?.[2] ?? null, id).toBe(sum(listed) > 0 ? money(sum(listed)) : null);
    }
  });
});
