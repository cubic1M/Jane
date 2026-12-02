import { PAY_APP_NAMES } from "@/config/costly-borrowing";
import { BANK_FEE_CATEGORIES, PROCESSOR_FEE_PAYEE } from "@/config/detection";
import { creditMayGiveFeeBack, netFeeCredits } from "./fee-credits";
import { ANNUAL_FEE_WORDS, FEE_PACE_MIN_CHARGES } from "@/config/found-policies";

// Bank fees in a year, the one definition (the brief's suggestion, the Today card's fees and
// Jane's answer all use it): fees in the bank-fee categories over the last twelve months, not
// a payment processor's. With under twelve months of data the figure is scaled up to a year and
// said to be an estimate. A fee the bank gave back (the same amount, on the same account,
// within FEE_REVERSAL_DAYS, on or after it: src/planning/fee-credits.ts) doesn't count; a part credit
// comes off the total. Pure.

export type FeeTx = {
  date: string;
  amountCents: number;
  description: string;
  pfc: string | null;
  // Fees are paced per account, as the report's findings are (src/detection/rules/fee-totals.ts).
  accountId?: string;
  // On a checking or savings account, which charges no late fee of its own: one paid from it is a
  // loan's or a bill's (debugger 11-16: Nelnet's $14 read "fees on Chase checking"), the late-fee
  // suggestion's to say. A card's own late fee is a fee on the card.
  onCash?: boolean;
};

// Money in that MAY give a fee back: filed under a bank-fee category (other bank fees too) or worded as a
// bank fee given back (a deposit's "credit" or a "consulting fee" is not), and not a payment processor's or a
// pay app's. Whether it gives THIS fee back is netFeeCredits': the amount must fit and what it says it
// refunds (a school's, a gym's) must be this fee's own.
export function givesFeeBack(t: Pick<FeeTx, "description" | "pfc" | "amountCents">): boolean {
  return (
    t.amountCents < 0 &&
    !PROCESSOR_FEE_PAYEE.test(t.description) &&
    !PAY_APP_NAMES.test(t.description) &&
    creditMayGiveFeeBack(t.description, t.pfc)
  );
}

// A fee charged, of the bank-fee categories, whichever account it is on.
function isCharged(t: Pick<FeeTx, "description" | "pfc">): boolean {
  return (
    BANK_FEE_CATEGORIES.includes(t.pfc as never) &&
    !PROCESSOR_FEE_PAYEE.test(t.description) &&
    // A pay advance app's tip is the advance's cost (costly borrowing), not a bank fee.
    !PAY_APP_NAMES.test(t.description)
  );
}

// A fee the bank itself charged, of the bank-fee categories.
export function isBankFee(t: Pick<FeeTx, "description" | "pfc" | "onCash">): boolean {
  return isCharged(t) && !(t.onCash && t.pfc === "BANK_FEES_LATE_FEES");
}

// Every credit set against exactly one fee, once, over ALL the fees charged: the late-fee card, the
// bank-fees card, the report's finding and the fee list each read their own fees from this one allocation,
// so a credit never comes off two cards (walker 12-01: $10 back on a $12 service fee came off the late
// fee on one card and the service fee on the other). Each row: the fee, its credits, what it still owes.
export function allocateFeeCredits<T extends FeeTx>(
  transactions: readonly T[],
  // A fee's own latest credit day (src/planning/fee-credits.ts canCredit): the fee refund watch's.
  latestDayOf?: (fee: T) => string | undefined,
) {
  return netFeeCredits(
    transactions.filter((t) => t.amountCents > 0 && isCharged(t)),
    transactions.filter(givesFeeBack),
    latestDayOf,
  );
}
// What kind of fee a line is, in words: the chat's answer and the fee list say it alike.
const FEE_KINDS: Record<string, string> = {
  BANK_FEES_OVERDRAFT_FEES: "an overdraft fee",
  BANK_FEES_INSUFFICIENT_FUNDS: "an insufficient funds fee",
  BANK_FEES_LATE_FEES: "a late fee",
  BANK_FEES_ATM_FEES: "an ATM fee",
  BANK_FEES_FOREIGN_TRANSACTION_FEES: "a foreign transaction fee",
  BANK_FEES_CASH_ADVANCE: "a cash advance fee",
};
const MONTHLY = /\b(?:monthly|maintenance|service charge|service fee|account fee)\b/i;
export function feeKindOf(t: Pick<FeeTx, "description" | "pfc">): string {
  return (
    FEE_KINDS[t.pfc ?? ""] ??
    (MONTHLY.test(t.description) ? "a monthly maintenance fee" : "a bank fee")
  );
}

export type BankFees = {
  // The fees seen, and a year's worth of them (equal with twelve months of data).
  seenCents: number;
  yearCents: number;
  count: number;
  monthsOfData: number;
  estimated: boolean;
  // The lines the figure is: each fee counted, and a fee given back that isn't paired with one
  // (money in, negative), newest first. They add up to seenCents; the fees among them are count.
  lines: FeeTx[];
};

// Each account's fees, on its own (debugger 11-01: a card's one late fee was paced along with
// checking's monthly fees, "about $200.00/yr" where the report said $77): what was seen, and a
// year's worth. The report's finding on each account is this (src/detection/rules/bank-fees.ts),
// and the dock and the chat add them up (bankFeesYear), so the three say one figure (gate B).
export type AccountFees = {
  accountId: string | undefined;
  seenCents: number;
  yearCents: number;
  count: number;
  // The months its own data covers, which its fees are paced over.
  months: number;
  // Its fees counted and its unpaired refunds, adding up to seenCents (BankFees.lines).
  lines: FeeTx[];
};

// The months of data: one count for every account, or each account's own (feeMonthsOf).
type Months = number | ((accountId: string | undefined) => number);

export function bankFeesByAccount(
  transactions: readonly FeeTx[],
  monthsOfData: Months,
): AccountFees[] {
  // A credit is set against the fee it was for: same account, on or after it, within FEE_REVERSAL_DAYS,
  // in any bank-fee category or worded as a fee given back (a bank files its "FEE REVERSAL" line under its
  // own category, not always the fee's: pairing by category made one upload's $34 fee given back read $102
  // a year in one bank's layout and $34 in another, gate B). A fee given back whole is not paid; a part
  // credit comes off the oldest fee still owing; a credit no fee can take is no fee's refund (walker
  // 12-01: a February credit cancelled an unpaid November fee).
  const net = allocateFeeCredits(transactions).filter((x) => x.leftCents > 0 && isBankFee(x.fee));
  const fees = net.map((x) => x.fee);
  const unpaired = net.flatMap((x) => x.credits);
  return [...new Set(fees.map((t) => t.accountId))].sort().flatMap((account) => {
    const months = Math.min(
      12,
      Math.max(1, typeof monthsOfData === "number" ? monthsOfData : monthsOfData(account)),
    );
    const rows = net.filter((x) => x.fee.accountId === account);
    const own = rows.map((x) => x.fee);
    const given = unpaired.filter((r) => r.accountId === account);
    const back = given.reduce((s, r) => s - r.amountCents, 0);
    const seen = own.reduce((s, t) => s + t.amountCents, 0) - back;
    if (seen <= 0) return [];
    // A card's annual fee comes once a year, so it counts once, not scaled up with the rest.
    // What is still owed of it, after a part credit.
    const yearly = Math.min(
      seen,
      rows
        .filter((x) => ANNUAL_FEE_WORDS.test(x.fee.description))
        .reduce((s, x) => s + x.leftCents, 0),
    );
    // One fee isn't a pace: it counts once (FEE_PACE_MIN_CHARGES).
    const paced =
      own.filter((t) => !ANNUAL_FEE_WORDS.test(t.description)).length >= FEE_PACE_MIN_CHARGES;
    return [
      {
        accountId: account,
        seenCents: seen,
        yearCents: paced ? Math.round((seen - yearly) * (12 / months)) + yearly : seen,
        count: own.length,
        months,
        lines: [...own, ...given],
      },
    ];
  });
}

export function bankFeesYear(
  transactions: readonly FeeTx[],
  monthsOfData: Months,
): BankFees | null {
  const accounts = bankFeesByAccount(transactions, monthsOfData);
  if (accounts.length === 0) return null;
  // The months the fees were seen in: the longest of the accounts' own.
  const months = Math.max(...accounts.map((a) => a.months));
  return {
    seenCents: accounts.reduce((s, a) => s + a.seenCents, 0),
    yearCents: accounts.reduce((s, a) => s + a.yearCents, 0),
    count: accounts.reduce((s, a) => s + a.count, 0),
    monthsOfData: months,
    estimated: months < 12,
    lines: accounts
      .flatMap((a) => a.lines)
      .sort((a, b) => b.date.localeCompare(a.date) || b.amountCents - a.amountCents),
  };
}
