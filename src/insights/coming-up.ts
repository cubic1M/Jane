import { addDays, daysBetween } from "@/detection/units";
import type { Deadline, DeadlineKind } from "@/insights/deadlines";

// "Coming up" on Today (spec step 79): the next few bills and deadlines in one list,
// soonest first. Pure: the bills forecast and the deadlines list in, rows out.

export type ComingUpBill = { merchant: string; date: string; amountCents: number };

export type ComingUpRow = {
  key: string;
  // YYYY-MM-DD.
  date: string;
  label: string;
  amountCents: number | null;
  // 0 is today.
  daysLeft: number;
  // Bills go to /bills, deadlines to /deadlines.
  href: "/bills" | "/deadlines";
  // What it is: a bill, or the deadline's kind. A return window's amount is the purchase, said
  // beside it but never owed (debug 3, 11-18).
  kind?: DeadlineKind | "bill";
  // One of the bills /bills lists: a bill's own row, or a deadline row that took a bill's place on
  // the same day (a renewal that is also the bill). Only these are counted and totalled as bills.
  bill?: true;
  // What /bills says that bill is, when the deadline row has an amount of its own.
  billCents?: number;
};

// Whether a row is one of the bills /bills lists: its own bill row, or a deadline row that took a
// bill's place. A row with no address is a bill's (the older shape of a row); only a deadline's
// address, /deadlines, makes it a deadline.
export const isBillRow = (r: Pick<ComingUpRow, "bill" | "href" | "kind">): boolean =>
  r.bill === true || (r.href !== "/deadlines" && r.kind !== "return");

// A bill that is the same thing as a deadline on the same day (a yearly renewal, a card payment).
export const sameThing = (bill: ComingUpBill, deadline: Deadline) =>
  // A return window is never a bill: its amount is the purchase price, not owed, and its title
  // ("Return window for Store") is not a bill's merchant.
  deadline.kind !== "return" &&
  bill.date === deadline.date &&
  (deadline.title.toLowerCase().startsWith(bill.merchant.toLowerCase()) ||
    deadline.amountCents === bill.amountCents);

// A bill that is also a deadline on the same day (a yearly renewal, a card payment) shows
// once, as the deadline, which says what it is ("Netflix renews"). Deadlines already past
// (the person's own, not yet marked done) are left to /deadlines.
export function comingUp(
  bills: ComingUpBill[],
  deadlines: Deadline[],
  asOf: string,
  { days, limit }: { days: number; limit?: number },
): ComingUpRow[] {
  const until = addDays(asOf, days);
  const within = (date: string) => date >= asOf && date <= until;
  const dated = deadlines.filter((d) => within(d.date));
  const rows: ComingUpRow[] = [
    ...dated.map((d) => ({
      key: `deadline:${d.key}`,
      date: d.date,
      label: d.title,
      amountCents: d.amountCents ?? bills.find((b) => sameThing(b, d))?.amountCents ?? null,
      daysLeft: daysBetween(asOf, d.date),
      href: "/deadlines" as const,
      kind: d.kind,
      ...(bills.some((b) => sameThing(b, d))
        ? {
            bill: true as const,
            billCents: bills.find((b) => sameThing(b, d))!.amountCents,
          }
        : {}),
    })),
    ...bills
      .filter((b) => within(b.date) && !dated.some((d) => sameThing(b, d)))
      .map((b) => ({
        key: `bill:${b.merchant}:${b.date}`,
        date: b.date,
        label: b.merchant,
        amountCents: b.amountCents,
        daysLeft: daysBetween(asOf, b.date),
        href: "/bills" as const,
        kind: "bill" as const,
        bill: true as const,
      })),
  ];
  return rows
    .sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label))
    .slice(0, limit);
}
