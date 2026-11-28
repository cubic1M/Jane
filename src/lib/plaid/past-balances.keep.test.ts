import { describe, expect, it } from "vitest";
import { DEMO_HISTORY_LOWEST_BANK_CENTS } from "@/config/net-worth";
import { addDays } from "@/detection/units";
import {
  workBackBalances,
  type PastAccount,
  type PastBalance,
  type PastTransaction,
} from "./past-balances";

// "A longer history never costs the days Jane already had" (founder: net worth always matches Plaid).
// Working back from today's balance is exact for every day until the transactions stop adding up at
// a month end; those days are kept, older ones are not written.

// The rule as it was before this change (all or nothing), kept here as the reference: for a history
// that adds up at every month end the new rule must give exactly the same rows.
function workedBackBefore(
  accounts: readonly PastAccount[],
  transactions: readonly PastTransaction[],
  oldest: string,
): PastBalance[] {
  const out: PastBalance[] = [];
  for (const a of accounts) {
    if (a.type !== "depository" && a.type !== "credit") continue;
    const debt = a.type === "credit";
    const sign = debt ? -1 : 1;
    const byDay = new Map<string, number>();
    for (const t of transactions)
      if (t.accountId === a.id) byDay.set(t.date, (byDay.get(t.date) ?? 0) + t.amountCents);
    const days = [...byDay.keys()].filter((d) => d <= a.anchorDay).sort();
    if (days.length === 0) continue;
    const first = addDays(days[0], -1) < oldest ? oldest : addDays(days[0], -1);
    const worked: PastBalance[] = [];
    let balance = a.anchorCents;
    for (let day = a.anchorDay; day > first;) {
      balance += sign * (byDay.get(day) ?? 0);
      day = addDays(day, -1);
      worked.push({ accountId: a.id, date: day, balanceCents: balance });
    }
    const ok = worked
      .filter((b) => addDays(b.date, 1).endsWith("-01"))
      .every((b) => b.balanceCents >= (debt ? 0 : DEMO_HISTORY_LOWEST_BANK_CENTS));
    if (ok) out.push(...worked.reverse());
  }
  return out;
}

// A small deterministic generator, so a failure names its seed.
const rng = (seed: number) => () =>
  (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;

const ANCHOR = "2026-11-20";
const checking = { id: "chk", type: "depository", anchorDay: ANCHOR, anchorCents: 300_000 };
const card = { id: "card", type: "credit", anchorDay: ANCHOR, anchorCents: 400_000 };

// One small transaction every few days from `from` up to the day before the anchor.
function ordinary(id: string, seed: number, from: string, to: string): PastTransaction[] {
  const next = rng(seed);
  const out: PastTransaction[] = [];
  for (let d = from; d <= to; d = addDays(d, 1 + Math.floor(next() * 4))) {
    // Money out mostly, a little in: never enough to push a month end past the limits.
    const cents = Math.round((next() < 0.8 ? 1 : -1) * (500 + next() * 4_000));
    out.push({ accountId: id, date: d, amountCents: cents });
  }
  return out;
}

const dates = (rows: readonly PastBalance[]) => rows.map((r) => r.date);

describe("past balances keep the days that add up", () => {
  it("a history that adds up at every month end gives the same rows as before, bank and card", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const moves = [
        ...ordinary("chk", seed, "2025-12-03", "2026-11-19"),
        ...ordinary("card", seed + 100, "2026-02-10", "2026-11-19"),
      ];
      const now = workBackBalances([checking, card], moves, "2000-01-01");
      expect(now.length, `seed ${seed}`).toBeGreaterThan(300);
      expect(now, `seed ${seed}`).toEqual(workedBackBefore([checking, card], moves, "2000-01-01"));
    }
  });

  it("the repo's own hand example is unchanged", () => {
    const hand = [
      { accountId: "chk", date: "2026-11-20", amountCents: 2000 },
      { accountId: "chk", date: "2026-11-19", amountCents: -50000 },
      { accountId: "chk", date: "2026-11-18", amountCents: 3000 },
    ];
    const account = { id: "chk", type: "depository", anchorDay: ANCHOR, anchorCents: 100000 };
    expect(workBackBalances([account], hand, "2000-01-01")).toEqual(
      workedBackBefore([account], hand, "2000-01-01"),
    );
  });

  // The invariant: a history that adds up for the last N months and fails before. Adding the older,
  // failing months (what the one-tap move does) leaves the last N months exactly as they were.
  it.each([1, 2, 3, 5, 8])(
    "the last %i months are identical before and after older failing months are added",
    (months) => {
      for (let seed = 1; seed <= 6; seed += 1) {
        const joinDay = addDays(`${ANCHOR.slice(0, 7)}-01`, -30 * months);
        const recent = ordinary("chk", seed, joinDay, "2026-11-19");
        // Older months: a $3,000 payment in leaves the account at -$3,000 before it (the bank's longer
        // history does not add up there), and then more small charges further back.
        const older: PastTransaction[] = [
          { accountId: "chk", date: addDays(joinDay, -20), amountCents: -900_000 },
          ...ordinary("chk", seed + 50, addDays(joinDay, -400), addDays(joinDay, -21)),
        ];
        const before = workBackBalances([checking], recent, "2000-01-01");
        const after = workBackBalances([checking], [...recent, ...older], "2000-01-01");
        // Every day held before is still there with the same figure to the cent.
        const kept = new Map(after.map((r) => [r.date, r.balanceCents]));
        for (const r of before) {
          expect(kept.get(r.date), `seed ${seed} ${r.date}`).toBe(r.balanceCents);
        }
        // Nothing older than the newest failing month end was written.
        const failing = after
          .filter((r) => addDays(r.date, 1).endsWith("-01"))
          .filter((r) => r.balanceCents < DEMO_HISTORY_LOWEST_BANK_CENTS);
        expect(failing).toEqual([]);
        // No kept day is one the rule calls implausible.
        expect(after.filter((r) => r.balanceCents < DEMO_HISTORY_LOWEST_BANK_CENTS)).toEqual([]);
        expect(after.length).toBeGreaterThanOrEqual(before.length);
      }
    },
  );

  it("an account that fails at two month ends keeps the days after the later one, in order, once each", () => {
    const moves: PastTransaction[] = [
      // Recent: adds up from June.
      ...[
        ["2026-06-02", 5000],
        ["2026-07-15", 5000],
        ["2026-09-01", 5000],
        ["2026-11-08", 5000],
      ].map(([date, amountCents]) => ({
        accountId: "chk",
        date: date as string,
        amountCents: amountCents as number,
      })),
      // Older: a $3,000 deposit on Jan 20 leaves -$1,250 before it, so Dec 31 and Nov 30 fail;
      // a $3,000 payment on Nov 5 brings Oct 31 back above the limit.
      { accountId: "chk", date: "2026-03-10", amountCents: 5000 },
      { accountId: "chk", date: "2026-01-20", amountCents: -300_000 },
      { accountId: "chk", date: "2025-11-05", amountCents: 300_000 },
      { accountId: "chk", date: "2025-03-04", amountCents: 5000 },
    ];
    const account = { id: "chk", type: "depository", anchorDay: ANCHOR, anchorCents: 150_000 };
    const rows = workBackBalances([account], moves, "2000-01-01");
    // Hand figures: after Jun 2 (the oldest recent charge) back to May 31: 150000 + 4 x 5000 = 170000;
    // Mar 10 undone: 175000 on Mar 9; the deposit undone: 175000 - 300000 = -125000 on Jan 19.
    // Jan 1 to Jan 19 carry -125000 (the stretch that still fails the rule) and are left out: the
    // first kept day is Jan 20, the first plausible one.
    expect(rows[0]).toEqual({ accountId: "chk", date: "2026-01-20", balanceCents: 175_000 });
    expect(rows.find((r) => r.date === "2026-01-19")).toBeUndefined();
    expect(rows.every((r) => r.balanceCents >= DEMO_HISTORY_LOWEST_BANK_CENTS)).toBe(true);
    expect(rows.find((r) => r.date === "2026-01-20")?.balanceCents).toBe(175_000);
    expect(rows.find((r) => r.date === "2026-05-31")?.balanceCents).toBe(170_000);
    expect(rows.at(-1)).toEqual({
      accountId: "chk",
      date: "2026-11-19",
      balanceCents: 170_000 - 20_000,
    });
    expect(new Set(dates(rows)).size).toBe(rows.length);
    // The short history's days (Jun 1 on) are exactly what they were without the older months.
    const short = workBackBalances(
      [account],
      moves.filter((m) => m.date >= "2026-06-01"),
      "2000-01-01",
    );
    expect(rows.filter((r) => r.date >= short[0].date)).toEqual(short);
  });

  it("a card that was in credit at a month end keeps the days after it", () => {
    // Owes $100 on Nov 20; bought $500 on Nov 5 after overpaying: on Nov 4 it was $400 in credit.
    const rows = workBackBalances(
      [{ id: "card", type: "credit", anchorDay: ANCHOR, anchorCents: 10_000 }],
      [
        { accountId: "card", date: "2026-11-05", amountCents: 50_000 },
        { accountId: "card", date: "2026-08-12", amountCents: 7_000 },
      ],
      "2000-01-01",
    );
    // Oct 31 (owed -$400) fails; Nov 1 to Nov 19 are kept, the card in credit until the purchase.
    // Nov 1 to Nov 4 were in credit (-40000): left out. Kept: Nov 5 to Nov 19, 15 days, none in credit.
    expect(rows[0]).toEqual({ accountId: "card", date: "2026-11-05", balanceCents: 10_000 });
    expect(rows.find((r) => r.date === "2026-11-04")).toBeUndefined();
    expect(rows.every((r) => r.balanceCents >= 0)).toBe(true);
    expect(rows.find((r) => r.date === "2026-11-05")?.balanceCents).toBe(10_000);
    expect(rows.at(-1)).toEqual({ accountId: "card", date: "2026-11-19", balanceCents: 10_000 });
    expect(rows).toHaveLength(15);
  });
});
