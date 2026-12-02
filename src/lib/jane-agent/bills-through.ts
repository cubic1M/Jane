import type { AccountForecast, Expected } from "@/detection/forecast";
import { pageDateValue } from "./answer-dates";

// The bills the chat may total about the balance forecast: rows a person can open on /bills
// (billsNextMonth: one month, a monthly bill once, every account), for the same days. The balance
// line keeps its own forecast; only the bills said beside it come from here. A dip is on ONE
// account, whose bills are a part of /bills' list (the others are on cards or other accounts), so
// both totals are given and the note says which is which: "$X in bills from <account> through
// <day>" or "$Y in bills through <day>", never "bills before then" with a figure that is neither.
export function billsThrough(
  forecast: Pick<AccountForecast, "accountId" | "accountName" | "lowest">,
  monthBills: readonly Expected[],
  monthEnd: string,
  money: (cents: number) => string,
) {
  // /bills lists one month: a dip past its last day is read through that day.
  const through = forecast.lowest.date < monthEnd ? forecast.lowest.date : monthEnd;
  const mine = monthBills.filter((b) => b.accountId === forecast.accountId && b.date <= through);
  const all = monthBills.filter((b) => b.date <= through);
  const sum = (rows: readonly Expected[]) => rows.reduce((total, b) => total + b.amountCents, 0);
  const day = pageDateValue(through) ?? through;
  return {
    billsBeforeThen: mine.map((b) => ({
      what: b.merchant,
      on: b.date,
      amount: money(b.amountCents),
    })),
    billsThrough: through,
    billsFromThisAccount: {
      account: forecast.accountName,
      count: mine.length,
      total: money(sum(mine)),
    },
    billsFromEveryAccount: { count: all.length, total: money(sum(all)) },
    billsNote: `Through ${day}: ${mine.length} of the ${all.length} bills on the Bills page are paid from ${forecast.accountName}. Say a bills total with its days and whose it is: "${money(sum(mine))} in bills from ${forecast.accountName} through ${day}", or "${money(sum(all))} in bills through ${day}" for every account. Never "bills before then" with either figure.`,
  };
}
