import { FEE_REFUND_WORDS, FEE_REVERSAL_DAYS } from "@/config/detection";

// Money given back for a fee, set against the fee it was for: the one place the late-fee card, the
// bank-fees card and the fee list decide what a credit cancels. A credit counts against a fee only on
// the SAME account, dated on or after the fee, and within FEE_REVERSAL_DAYS of it; the exact amount
// first, then a part credit takes the oldest fee still owing. Pure. Fees are positive cents, credits
// negative (money in).

export type FeeCreditLine = {
  date: string;
  amountCents: number;
  accountId?: string;
  // The category (PFC detailed), when the line has one.
  pfc?: string | null;
};

// A credit filed under one kind of fee (late, overdraft, ATM...) is for that kind; one filed under other
// bank fees or under no fee category (a linked bank files a reversal by no category of its own) is for
// any.
const kindOf = (pfc: string | null | undefined): string | null =>
  pfc?.startsWith("BANK_FEES_") && pfc !== "BANK_FEES_OTHER_BANK_FEES" ? pfc : null;

// Money in that gives a late fee back: filed as a late fee, or worded as a fee given back (a linked bank
// gives a reversal no category of its own, and Jane's own rule files "LATE FEE REVERSAL" under other
// bank fees: FEE_REFUND_WORDS).
export function givesLateFeeBack(t: {
  amountCents: number;
  description: string;
  pfc: string | null;
}): boolean {
  return (
    t.amountCents < 0 && (t.pfc === "BANK_FEES_LATE_FEES" || FEE_REFUND_WORDS.test(t.description))
  );
}

// Whole days from `from` to `to` (YYYY-MM-DD, the person's own days, never a UTC instant).
function daysAfter(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

export function canCredit(fee: FeeCreditLine, credit: FeeCreditLine): boolean {
  const kind = kindOf(credit.pfc);
  return (
    fee.accountId === credit.accountId &&
    (kind === null || kind === fee.pfc) &&
    credit.date >= fee.date &&
    daysAfter(fee.date, credit.date) <= FEE_REVERSAL_DAYS
  );
}

export type NetFee<F, C> = { fee: F; credits: C[]; leftCents: number };

// Each fee with the credits set against it and what it still owes (0 when given back whole). A credit
// goes to one fee only, so a credit larger than the fee's rest gives that fee back and the excess is not
// carried on; a credit no fee can take is set against none.
export function netFeeCredits<F extends FeeCreditLine, C extends FeeCreditLine>(
  fees: readonly F[],
  credits: readonly C[],
): NetFee<F, C>[] {
  const byDate = (a: FeeCreditLine, b: FeeCreditLine) => a.date.localeCompare(b.date);
  const rows: NetFee<F, C>[] = [...fees]
    .sort(byDate)
    .map((fee) => ({ fee, credits: [], leftCents: fee.amountCents }));
  const free = [...credits].sort(byDate);
  const give = (row: NetFee<F, C>, credit: C) => {
    row.credits.push(credit);
    row.leftCents = Math.max(0, row.leftCents + credit.amountCents);
    free.splice(free.indexOf(credit), 1);
  };
  for (const row of rows) {
    const exact = free.find((c) => c.amountCents === -row.fee.amountCents && canCredit(row.fee, c));
    if (exact) give(row, exact);
  }
  for (const credit of [...free]) {
    const row = rows.find((r) => r.leftCents > 0 && canCredit(r.fee, credit));
    if (row) give(row, credit);
  }
  return rows;
}
