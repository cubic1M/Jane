import { categorizeByRules } from "@/categorize/rules";
import { categoryOf } from "@/categorize/taxonomy";
import {
  ACCOUNT_MARKER_WORDS,
  BANK_ONLY_KINDS,
  BANK_FEE_KIND_WORDS,
  CARD_ISSUERS,
  FEE_CONNECTORS,
  FEE_NOUNS,
  FEE_REFUND_MAX_MULTIPLE,
  FEE_REVERSAL_DAYS,
  FEE_WORD_KINDS,
  GIVEN_BACK_STRONG,
  GIVEN_BACK_WEAK,
  INCOME_CREDIT_PHRASES,
  MERCHANT_PRIMARIES,
  FEE_FILLER_WORDS,
  FEE_PREFIX_BANK_WORDS,
  NOT_A_BANK_SUBJECT,
  SUBJECT_STOP_WORDS,
  SUBJECT_WINDOW,
} from "@/config/detection";

// Money given back for a fee, set against the fee it was for: the one place the late-fee card, the
// bank-fees card and the fee list decide what a credit cancels. A credit counts against a fee only on the
// SAME account, dated on or after the fee, within FEE_REVERSAL_DAYS of it, whose AMOUNT fits (at most the
// fee, or at most the open fees of its kind when one line gives several back) and which does not say it
// refunds something else (refundSubject). The exact amount first, then a part credit takes the oldest fee
// still owing. Pure. Fees are positive cents, credits negative (money in).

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

// The kind a line is: its category, else what its words name (a hard kind is a bank-fee category or
// interest; a soft one, service, annual or paper statement, is only a preference). A credit that names a
// bank's own fee AND interest ("LATE FEE AND INTEREST REVERSAL") is the fee's: only a line whose one kind is
// interest is an interest credit.
const INTEREST_KIND = "BANK_FEES_INTEREST_CHARGE";
function kindOfLine(line: FeeCreditLine): string | null {
  const description = withoutJoinedInterest(line.description ?? "");
  const kind =
    specificFeeKind(line.pfc) ??
    FEE_WORD_KINDS.find(([words]) => words.test(description))?.[1] ??
    null;
  return kind === INTEREST_KIND ? (hardFeeNamed(description) ?? kind) : kind;
}
// The bank-fee kind (late, overdraft, ATM...) a fee noun in the line names: the noun with the two words in
// front of it, so "late fee" and "returned item fee" count and "interest on a late payment" does not.
function hardFeeNamed(description: string): string | null {
  const words = wordsOf(description);
  for (let i = 0; i < words.length; i++) {
    if (!FEE_NOUNS.has(words[i]!)) continue;
    // "Overdraft interest charge" is interest on an overdraft, not an overdraft fee.
    if (words[i - 1] === "interest" || words[i - 1] === "finance") continue;
    // Interest named first governs the fee after it: "INTEREST ON LATE FEE REFUND" refunds interest. (Interest
    // joined to the fee by "and" was taken out of the line already: withoutJoinedInterest.)
    if (words.slice(0, i).some((w) => w === "interest" || w === "finance")) continue;
    const phrase = words.slice(Math.max(0, i - 2), i + 1).join(" ");
    const hit = FEE_WORD_KINDS.find(
      ([pattern, kind]) =>
        kind.startsWith("BANK_FEES_") && kind !== INTEREST_KIND && pattern.test(phrase),
    );
    if (hit) return hit[1];
  }
  return null;
}
// Interest joined to a fee by "and" ("LATE FEE AND INTEREST REVERSAL", "INTEREST AND LATE FEE REVERSAL",
// "INTEREST & FEES REVERSED", "FINANCE CHARGE AND LATE FEE REFUND") is taken out: the line gives the fee back
// as well, and reads as the fee's words alone. Interest named alone, or first with "on", stays interest.
const JOINED_INTEREST =
  /\b(?:interest|finance)(?: charges?)?\s*(?:and|&|\/|\+|,)\s*(?!interest|finance)|\s*(?:and|&|\/|\+|,)\s*(?:interest|finance)(?: charges?)?\b/gi;
const withoutJoinedInterest = (text: string): string => text.replace(JOINED_INTEREST, " ");
const isHard = (kind: string | null) => kind?.startsWith("BANK_FEES_") ?? false;

// The words of a line, lower case, a deposit's own "ACH CREDIT" / "WIRE CREDIT" left out.
const wordsOf = (text: string): string[] =>
  withoutJoinedInterest(text)
    .toLowerCase()
    .replace(INCOME_CREDIT_PHRASES, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

// A deposit's own "ACH CREDIT" / "WIRE CREDIT" wording: no category brings it back as a refund without
// refund words of its own.
const hasDepositPhrase = (description: string): boolean =>
  new RegExp(INCOME_CREDIT_PHRASES.source, "i").test(description);

// An interest or finance charge given back: it is no bank fee, so it cancels none and confirms no fee refund.
export const isInterestCredit = (description: string): boolean =>
  kindOfLine({ date: "", amountCents: 0, description }) === "BANK_FEES_INTEREST_CHARGE";

// Whether the words in front of the fee noun at `i` name a bank-fee kind: the word right in front of it, or
// that one after a filler ("LATE PAYMENT FEE"). A kind word across another noun does not count
// ("MONTHLY PARKING FEE" is a parking fee).
function kindTouches(words: readonly string[], i: number): boolean {
  const one = words[i - 1];
  if (one === undefined) return false;
  if (BANK_FEE_KIND_WORDS.has(one)) return true;
  const two = words[i - 2];
  return FEE_FILLER_WORDS.has(one) && two !== undefined && BANK_FEE_KIND_WORDS.has(two);
}

// Words that say a BANK fee was given back (FEE_NOUNS in src/config/detection/fees.ts): a fee or charge that
// a bank-fee kind names, or none named at all, and a word for giving it back; "credit" and "adjustment"
// only beside a kind. "CONSULTING FEE ADJUSTMENT" and "ACH CREDIT ... SPEAKING FEE" are income.
export function wordsGiveFeeBack(description: string): boolean {
  if (isInterestCredit(description)) return false;
  const words = wordsOf(description);
  const strong = words.some((w) => GIVEN_BACK_STRONG.has(w));
  if (!strong && !words.some((w) => GIVEN_BACK_WEAK.has(w))) return false;
  return words.some((w, i) => {
    if (!FEE_NOUNS.has(w)) return false;
    if (kindTouches(words, i)) return true;
    const before = words[i - 1];
    return (
      strong &&
      (before === undefined || GIVEN_BACK_STRONG.has(before) || FEE_CONNECTORS.has(before))
    );
  });
}

// A fee noun that belongs to something else: every fee or charge in the line follows a word that names no
// bank-fee kind, no giving back, no connector and no number ("SHIPPING FEE", "DOCTOR VISIT FEE",
// "CONSULTING FEE"). A line with no fee noun names no other fee.
export function namesOtherFee(description: string): boolean {
  const words = wordsOf(description);
  const nouns = words.map((w, i) => (FEE_NOUNS.has(w) ? i : -1)).filter((i) => i >= 0);
  if (nouns.length === 0) return false;
  return nouns.every((i) => {
    const before = words[i - 1];
    if (kindTouches(words, i)) return false;
    return (
      before !== undefined &&
      !/^[0-9]+$/.test(before) &&
      !GIVEN_BACK_STRONG.has(before) &&
      !GIVEN_BACK_WEAK.has(before) &&
      !FEE_CONNECTORS.has(before) &&
      !SUBJECT_STOP_WORDS.has(before)
    );
  });
}

// Whether a money-in line, with the category it is filed under, may be a bank fee given back (before its
// amount, account and date are asked): a hard bank-fee category says so by itself; other bank fees says so
// unless the line's own fee is something else's; with no category the words must say it.
export function creditMayGiveFeeBack(description: string, pfc: string | null | undefined): boolean {
  if (isInterestCredit(description)) return false;
  // Filed as a shop's or a service's, not the bank's: a company's own fee coming back, whatever its words.
  // (Not for a card's annual fee or a paper statement fee, which only a bank charges: a co-branded card's "UBER VISA
  // ANNUAL FEE CREDIT" is filed under Uber by Jane's own rules.)
  if (
    isMerchantCategory(pfc) &&
    !BANK_ONLY_KINDS.includes(kindOfLine({ date: "", amountCents: 0, description }) ?? "")
  )
    return false;
  if (specificFeeKind(pfc) !== null && pfc !== "BANK_FEES_INTEREST_CHARGE") return true;
  if (pfc === "BANK_FEES_OTHER_BANK_FEES")
    return hasDepositPhrase(description)
      ? wordsGiveFeeBack(description)
      : !namesOtherFee(description);
  return wordsGiveFeeBack(description);
}

// The words of a bank or card company's name in a line (CARD_ISSUERS, the one list of who is a bank): a bank
// puts its own name in front of its fee ("CHASE SERVICE FEE REFUND", "BANK OF AMERICA ANNUAL FEE REFUND"), which
// names no third party.
const bankNameWords = (description: string): Set<string> =>
  new Set(
    CARD_ISSUERS.flatMap(([pattern]) => {
      const hit = pattern.exec(description);
      if (!hit) return [];
      // The whole word the match ends in ("BARCLAYS" for the pattern's "barclay").
      const rest = /^[a-z0-9]*/i.exec(description.slice(hit.index + hit[0].length))![0];
      return wordsOf(hit[0] + rest);
    }),
  );

// Whether a category is a shop's or a service's (MERCHANT_PRIMARIES in src/config/detection/fees.ts).
const isMerchantCategory = (pfc: string | null | undefined): boolean => {
  const primary = pfc ? categoryOf(pfc)?.primary : undefined;
  return primary !== undefined && MERCHANT_PRIMARIES.includes(primary);
};

// Whether Jane already knows these words as a shop or a service that is not a bank: its own category rules
// (src/categorize/rules.ts, the one place that says "DOORDASH is a restaurant, UBER a ride") file them under a
// shop's category, read both ways since a refund is money in and the rules know some names only as money out.
// Words no rule knows are not evidence of a third party: a bank, a credit union or a card's product name is in no
// list, and a refund that names no known company is the bank's (src/config/detection/fees.ts, PAYEE).
const knownShop = (text: string): boolean =>
  [-1, 1].some((sign) =>
    isMerchantCategory(
      categorizeByRules({ description: text.toUpperCase(), amountCents: sign * 1_200, hints: {} })
        ?.detailed,
    ),
  );

// A word in front of a fee noun that could name a third party: none of a bank's own name, its own fee words, a
// word for giving back, a connector, a filler or a number.
const couldNamePayee = (w: string, banks: ReadonlySet<string>): boolean =>
  w.length > 1 &&
  !banks.has(w) &&
  !BANK_FEE_KIND_WORDS.has(w) &&
  !FEE_PREFIX_BANK_WORDS.has(w) &&
  !FEE_FILLER_WORDS.has(w) &&
  !FEE_CONNECTORS.has(w) &&
  !FEE_NOUNS.has(w) &&
  !GIVEN_BACK_STRONG.has(w) &&
  !GIVEN_BACK_WEAK.has(w) &&
  !/^[0-9]+$/.test(w);

// What a credit says it refunds when that is not a bank's fee: the school, shop, booking, gym or club words
// in front of its fee noun (or after "for"), never an account, street, branch or card name (SUBJECT in
// src/config/detection/fees.ts). It can cancel only a fee whose own text carries the same words.
export function refundSubject(
  description: string | undefined,
  kind: string | null = description ? kindOfLine({ date: "", amountCents: 0, description }) : null,
): string[] {
  if (!description) return [];
  // A third party's name in front of a late, overdraft or ATM fee is the company that charged it (a finance
  // company's late fee, given back): only the soft and no-kind refunds, where a shop's "service fee" looks like a
  // bank's, are asked who they are for.
  const words = wordsOf(description);
  let anchor = words.findIndex((w) => FEE_NOUNS.has(w));
  // Only a line with a fee phrase has a payee in front of it.
  // A card's annual fee and a paper statement fee are charged by a bank or card company only (BANK_ONLY_KINDS): the
  // words in front are a card's name ("DELTA SKYMILES", "MARRIOTT BONVOY"), never a shop's refund.
  const askPayee = !isHard(kind) && !BANK_ONLY_KINDS.includes(kind ?? "") && anchor >= 0;
  const banks = bankNameWords(description);
  if (anchor < 0)
    anchor = words.findIndex((w) => GIVEN_BACK_STRONG.has(w) || GIVEN_BACK_WEAK.has(w));
  if (anchor < 0) return [];
  const found = new Set<string>();
  const maybe: string[] = [];
  for (let j = anchor - 1; j >= Math.max(0, anchor - SUBJECT_WINDOW); j--) {
    const w = words[j]!;
    if (SUBJECT_STOP_WORDS.has(w)) break;
    // A card's "annual membership fee" is the bank's.
    if (w === "membership" && words[j - 1] === "annual") continue;
    if (NOT_A_BANK_SUBJECT.has(w)) found.add(w);
    else if (askPayee && couldNamePayee(w, banks)) maybe.unshift(w);
  }
  // A name in front is a third party's only when Jane knows it as a shop or a service: the words together, or
  // any one of them. Otherwise the line is the bank's.
  if (maybe.length > 0)
    for (const w of knownShop(maybe.join(" ")) ? maybe : maybe.filter(knownShop)) found.add(w);
  for (let k = anchor + 1; k < words.length; k++) {
    if (SUBJECT_STOP_WORDS.has(words[k]!)) break;
    if (words[k] !== "for") continue;
    // Whatever "for" names that is no bank-fee kind or number is what was refunded ("FEE REFUND FOR SHIPPING",
    // "OVERDRAFT FEE REFUND ISSUED FOR TUITION").
    // After "for": numbers and connectors are skipped, an account marker ends the phrase ("FOR ACCT ABC123" names
    // nothing), a street or branch word is skipped ("FOR STREET PARKING" names parking), and the first other
    // word is what was refunded unless it is a bank-fee kind.
    for (const w of words.slice(k + 1)) {
      if (FEE_CONNECTORS.has(w) || /^[0-9]+$/.test(w) || SUBJECT_STOP_WORDS.has(w)) {
        if (ACCOUNT_MARKER_WORDS.has(w)) break;
        continue;
      }
      if (!BANK_FEE_KIND_WORDS.has(w)) found.add(w);
      break;
    }
    break;
  }
  return [...found];
}

// Whole days from `from` to `to` (YYYY-MM-DD, the person's own days, never a UTC instant).
function daysAfter(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

// `latestDay`, when given, replaces the time rule for THIS fee: the credit may be dated up to that day
// (on or after the fee) instead of up to FEE_REVERSAL_DAYS after it. Every other rule is the same. The
// fee card's own netting never passes it; the fee refund watch passes it for the fees a sent message
// listed (src/planning/outcomes.ts feeRefundCredits).
export function canCredit(fee: FeeCreditLine, credit: FeeCreditLine, latestDay?: string): boolean {
  const kind = kindOfLine(credit);
  const feeKind = kindOfLine(fee);
  const feeWords = new Set(wordsOf(fee.description ?? ""));
  return (
    fee.accountId === credit.accountId &&
    refundSubject(credit.description, kind).every((w) => feeWords.has(w)) &&
    // A credit that names a kind of fee gives back that kind: a hard kind (late, overdraft, ATM...) only its own,
    // a soft one (service, annual, paper statement) its own or a fee of no hard kind, never an overdraft or late fee.
    // A bank-only kind (an annual or paper statement fee) gives back only its own kind or a fee of no kind.
    (kind === null ||
      kind === feeKind ||
      (!isHard(kind) &&
        !isHard(feeKind) &&
        (!BANK_ONLY_KINDS.includes(kind) || feeKind === null))) &&
    credit.date >= fee.date &&
    (latestDay === undefined
      ? daysAfter(fee.date, credit.date) <= FEE_REVERSAL_DAYS
      : credit.date <= latestDay)
  );
}

export type NetFee<F, C> = { fee: F; credits: C[]; leftCents: number };

// Each fee with the credits set against it and what it still owes (0 when given back whole). A credit
// counts only when its AMOUNT fits: at most the fee it is set against or, when no one fee is as large, at
// most the open fees it can credit added up (one line giving several back, taken oldest first, a piece of
// the credit recorded against each). A larger one is no refund of these fees (a $400 "ACH CREDIT ...
// CONSULTING FEE" never cancels a $34 fee) and is set against none.
export function netFeeCredits<F extends FeeCreditLine, C extends FeeCreditLine>(
  fees: readonly F[],
  credits: readonly C[],
  // A fee's own latest credit day, when it has one (see canCredit); undefined keeps the usual time rule.
  latestDayOf: (fee: F) => string | undefined = () => undefined,
): NetFee<F, C>[] {
  const byDate = (a: FeeCreditLine, b: FeeCreditLine) => a.date.localeCompare(b.date);
  const rows: NetFee<F, C>[] = [...fees]
    .sort(byDate)
    .map((fee) => ({ fee, credits: [], leftCents: fee.amountCents }));
  const free = [...credits].sort(byDate);
  const give = (row: NetFee<F, C>, credit: C, cents: number) => {
    row.credits.push(cents === -credit.amountCents ? credit : { ...credit, amountCents: -cents });
    row.leftCents -= cents;
  };
  const used = (credit: C) => free.splice(free.indexOf(credit), 1);
  // The fees of the credit's own kind first (and only, when there is one to take it: a $39 service-fee
  // refund is not a late fee's), else any it can credit.
  const poolOf = (credit: C) => {
    const reachable = rows.filter((r) => canCredit(r.fee, credit, latestDayOf(r.fee)));
    const own = reachable.filter((r) => kindOfLine(r.fee) === kindOfLine(credit));
    // Fees of its own kind that are already given back keep it off the other kinds.
    const pool = kindOfLine(credit) !== null && own.length > 0 ? own : reachable;
    return pool.filter((r) => r.leftCents > 0);
  };
  // The exact amount before any part credit.
  for (const credit of [...free]) {
    const row = poolOf(credit).find(
      (r) => r.credits.length === 0 && r.fee.amountCents === -credit.amountCents,
    );
    if (row) {
      give(row, credit, -credit.amountCents);
      used(credit);
    }
  }
  // A part credit: the oldest fee still owing at least as much.
  for (const credit of [...free]) {
    const row = poolOf(credit).find((r) => r.leftCents >= -credit.amountCents);
    if (row) {
      give(row, credit, -credit.amountCents);
      used(credit);
    }
  }
  // One line giving several fees back: at most what they still owe, oldest first.
  for (const credit of [...free]) {
    let rest = -credit.amountCents;
    // Fees of ONE kind: the first kind, oldest fee first, whose open fees add up to the credit.
    const all = poolOf(credit);
    const pool = [...new Set(all.map((r) => kindOfLine(r.fee)))]
      .map((kind) => all.filter((r) => kindOfLine(r.fee) === kind))
      .find((group) => group.reduce((n, r) => n + r.leftCents, 0) >= rest);
    if (!pool) continue;
    for (const row of pool) {
      const cents = Math.min(rest, row.leftCents);
      if (cents <= 0) break;
      give(row, credit, cents);
      rest -= cents;
    }
    used(credit);
  }
  // A credit that NAMES the kind of fees it gives back (a hard category, or words: "LATE FEE REFUND") and has
  // fees of that kind on the account inside the window cancels the open ones even when it is larger than they
  // are (the rest was a fee from before the data starts; the excess is not used), up to
  // FEE_REFUND_MAX_MULTIPLE times the largest fee of that kind: past that it is not a fee refund. A credit of
  // no kind, or of another kind than the fees there, never gets this (it must fit above).
  for (const credit of [...free]) {
    if (kindOfLine(credit) === null) continue;
    const own = rows.filter(
      (r) =>
        canCredit(r.fee, credit, latestDayOf(r.fee)) && kindOfLine(r.fee) === kindOfLine(credit),
    );
    const largest = Math.max(0, ...own.map((r) => r.fee.amountCents));
    let rest = -credit.amountCents;
    if (own.length === 0 || rest > FEE_REFUND_MAX_MULTIPLE * largest) continue;
    for (const row of own.filter((r) => r.leftCents > 0)) {
      const cents = Math.min(rest, row.leftCents);
      give(row, credit, cents);
      rest -= cents;
    }
    used(credit);
  }
  return rows;
}
