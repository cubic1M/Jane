import type { AccountForecast, Expected } from "@/detection/forecast";
import { pageDateValue } from "./answer-dates";

// The bills the chat may total beside the balance forecast. A person reading "bills before Dec 15"
// compares it with the Bills page, so the plain figure (`bills`) IS the page's: every account's
// bills through that day (billsNextMonth: one month, a monthly bill once). A bill the tool cannot
// place on an account (no accountId) counts there and in no account's own figure. The dipping
// account's own bills are only ever given inside `billsFromThisAccount`, with the account's name,
// the day and a note, and only when they differ from the page's: with one account (or every bill
// on it) there is one total and nothing to label. The ledger refuses an answer that says the
// account's figure without its name and the day (figure-ledger.ts, billsTotalProblems).
export function billsThrough(
  forecast: Pick<AccountForecast, "accountId" | "accountName" | "lowest">,
  monthBills: readonly Expected[],
  monthEnd: string,
  money: (cents: number) => string,
  accountNames: ReadonlyMap<string, string> = new Map(),
) {
  // /bills lists one month: a dip past its last day is read through that day.
  const through = forecast.lowest.date < monthEnd ? forecast.lowest.date : monthEnd;
  const mine = monthBills.filter((b) => b.accountId === forecast.accountId && b.date <= through);
  const all = monthBills.filter((b) => b.date <= through);
  const sum = (rows: readonly Expected[]) => rows.reduce((total, b) => total + b.amountCents, 0);
  const day = pageDateValue(through) ?? through;
  const allTotal = money(sum(all));
  const differs = sum(mine) !== sum(all) || mine.length !== all.length;
  return {
    billsThrough: through,
    // Every account's, as the Bills page lists them for these days.
    bills: {
      through: day,
      from: "every account",
      count: all.length,
      total: allTotal,
      rows: all.map((b) => ({
        what: b.merchant,
        on: b.date,
        amount: money(b.amountCents),
        paidFrom: (b.accountId && accountNames.get(b.accountId)) || "an account Jane can't tell",
      })),
    },
    ...(differs
      ? {
          billsFromThisAccount: {
            account: forecast.accountName,
            through: day,
            count: mine.length,
            total: money(sum(mine)),
            note: `Only the bills paid from ${forecast.accountName}, not the Bills page's. Say it only with the account's name and the day ("${money(sum(mine))} in bills from ${forecast.accountName} through ${day}").`,
          },
        }
      : {}),
    billsNote: differs
      ? `For a bills total say the Bills page's: "${allTotal} in bills through ${day}" (every account). The ${forecast.accountName} part of it, ${money(sum(mine))}, is said only as "from ${forecast.accountName}", with the day. Never "bills before then".`
      : `${allTotal} in bills through ${day}: every bill is paid from ${forecast.accountName}, so it is the Bills page's total too. Say it with the day, never "bills before then".`,
  };
}
