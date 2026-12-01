import {
  FEE_REFUND_WORDS,
  FEE_REVERSAL_DAYS,
  FEE_WORD_KINDS,
  ISSUER_NAME,
  NOT_A_BANK_FEE,
} from "@/config/detection";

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
  description?: string;
};

// A credit filed under one kind of fee (late, overdraft, ATM...) is for that kind; one filed under other
// bank fees or under no fee category (a linked bank files a reversal by no category of its own) is for
// any.
export const specificFeeKind = (pfc: string | null | undefined): string | null =>
  pfc?.startsWith("BANK_FEES_") && pfc !== "BANK_FEES_OTHER_BANK_FEES" ? pfc : null;

// The kind a line is for: its category, else what its words name (a hard kind is a bank-fee category or
// interest; a soft one, service, annual or paper statement, is only a preference).
function kindOfLine(line: FeeCreditLine): string | null {
  return (
    specificFeeKind(line.pfc) ??
    FEE_WORD_KINDS.find(([words]) => words.test(line.description ?? ""))?.[1] ??
    null
  );
}
const isHard = (kind: string | null) => kind?.startsWith("BANK_FEES_") ?? false;

// Clearly about something that is not a bank or card fee, the issuer's own name aside.
export function notABankFee(description: string): boolean {
  return NOT_A_BANK_FEE.test(description.replace(ISSUER_NAME, " "));
}

// An interest or finance charge given back: it is no bank fee, so it cancels none and confirms no fee refund.
export const isInterestCredit = (description: string): boolean =>
  kindOfLine({ date: "", amountCents: 0, description }) === "BANK_FEES_INTEREST_CHARGE";

// Words that say a bank or card fee was given back, and are not about something else.
export function wordsGiveFeeBack(description: string): boolean {
  return (
    FEE_REFUND_WORDS.test(description) &&
    !notABankFee(description) &&
    !isInterestCredit(description)
  );
}

// Whole days from `from` to `to` (YYYY-MM-DD, the person's own days, never a UTC instant).
function daysAfter(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

export function canCredit(fee: FeeCreditLine, credit: FeeCreditLine): boolean {
  const kind = kindOfLine(credit);
  return (
    fee.accountId === credit.accountId &&
    (!isHard(kind) || kind === kindOfLine(fee)) &&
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
  // The fee of the credit's own kind first (and only, when there is one to take it: a $39 service-fee
  // refund is not a late fee's), then the oldest; the exact amount before any part credit.
  const take = (credit: C, owing: (r: NetFee<F, C>) => boolean) => {
    const eligible = rows.filter((r) => r.leftCents > 0 && canCredit(r.fee, credit));
    const own = eligible.filter((r) => kindOfLine(r.fee) === kindOfLine(credit));
    const pool = kindOfLine(credit) !== null && own.length > 0 ? own : eligible;
    const row = pool.find(owing);
    if (row) give(row, credit);
  };
  for (const credit of [...free])
    take(credit, (r) => r.credits.length === 0 && r.fee.amountCents === -credit.amountCents);
  for (const credit of [...free]) take(credit, () => true);
  return rows;
}
