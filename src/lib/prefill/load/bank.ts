import { ANNUAL_FEE_WORDS } from "@/config/found-policies";
import type { PrismaClient } from "@/generated/prisma/client";
import { loadCounting, onlyCountedRows } from "@/lib/account-copies";
import { addDays, isoDay } from "@/lib/dates";
import { CHECK_LOOKBACK_DAYS } from "@/config/outcomes";
import { scopedFor } from "@/lib/db-scoped";
import { db as defaultClient } from "@/lib/db";
import { prepareExplainInput } from "@/lib/explain-input";
import { allocateFeeCredits } from "@/planning/bank-fees";
import { feeContext } from "@/lib/prefill/fee-lines";
import { ISO_DAY, list, obj, text, wholeCents, type Loaded } from "@/lib/prefill/load/shared";
import type { FeeLine } from "@/lib/prefill/types";

// The bank-account loader (design note E): for a bank-fees finding, the bank, the account and the
// fee lines. It is OUTSIDE the draftPayload cut, because that cut carries neither the bank's name
// nor the account, so it reads the finding's account and the accounts table directly; but it never
// reads a transaction DESCRIPTION into the sheet. The fee lines are the explain input's own (date,
// amount, a kind label), and the account is described by its kind and last four, read now and never
// stored (the sheet's text carries them; nothing keeps them).
//
// Returns null for a finding made only of a card's annual fee (it keeps its call script) or with no
// fee line to ask about.

type FindingRow = { type: Parameters<typeof prepareExplainInput>[0]["type"]; evidence: unknown };

// "checking account ending in 4821". The account's name is never used: it can be anything the person
// or the bank typed.
const KINDS: Record<string, string> = {
  checking: "checking account",
  savings: "savings account",
  "money market": "money market account",
  "credit card": "credit card",
};

export function accountPhrase(subtype: string | null, mask: string | null): string | null {
  const kind = subtype ? (KINDS[subtype.toLowerCase()] ?? null) : null;
  const last = mask && /^\d{2,4}$/.test(mask) ? mask : null;
  if (kind && last) return `${kind} ending in ${last}`;
  if (last) return `account ending in ${last}`;
  return kind;
}

// A finding of nothing but a card's annual fee. Reads the descriptions to decide, and says only yes
// or no.
export function annualFeeOnly(evidence: unknown): boolean {
  const rows = list(obj(evidence).transactions).map((r) => text(obj(r).description) ?? "");
  return rows.length > 0 && rows.every((d) => ANNUAL_FEE_WORDS.test(d));
}

// The fees still open, each at what the bank has not given back: the finding's evidence keeps a part
// refunded fee at its FULL amount and lists the credit as a row of its own, so the amounts come from
// the same allocation the card's figure comes from (allocateFeeCredits), run over the evidence's own
// rows. A fee given back whole has no line. The explain input's rows pair with the evidence's by
// position (same list, same order, no filter: pinned by a test); a label is read from the pair. Null
// when a row cannot be read or the two lists do not pair, so the old kit stays rather than a guess.
// `live`: what each fee still owes on the account's own transactions NOW (liveFeeLeft), by the fee's
// transaction id. The evidence is as of the last scan, so a credit the bank gave since is not in it; a
// fee the live allocation has given back whole is not listed, and a part given back is listed at what is
// left, so a message never asks the bank to review a fee it already credited.
export function openFeeLines(
  evidence: Record<string, unknown>,
  prepared: readonly { date: string; kind?: string }[],
  live: ReadonlyMap<string, number> | null = null,
): FeeLine[] | null {
  const rows = list(evidence.transactions).map(obj);
  if (rows.length !== prepared.length) return null;
  const accountId = text(evidence.accountId) ?? undefined;
  const read = rows.map((row, idx) => ({
    idx,
    date: typeof row.date === "string" ? row.date : "",
    amountCents: wholeCents(row.amountCents) ?? Number.NaN,
    description: text(row.description) ?? "",
    pfc: text(row.category),
    accountId,
    id: text(row.id) ?? undefined,
  }));
  if (read.some((r) => !ISO_DAY.test(r.date) || Number.isNaN(r.amountCents))) return null;
  return allocateFeeCredits(read)
    .map((net) => ({
      net,
      cents:
        net.fee.id && live?.has(net.fee.id)
          ? Math.min(net.leftCents, live.get(net.fee.id) ?? 0)
          : net.leftCents,
    }))
    .filter(({ cents }) => cents > 0)
    .map(({ net, cents }) => ({
      date: net.fee.date,
      cents,
      label: prepared[net.fee.idx].kind ?? "fee",
      ...(net.fee.id ? { txId: net.fee.id } : {}),
    }));
}

// What each fee of the account still owes on its own transactions now, by transaction id: the same
// allocation the fee card reads (allocateFeeCredits), over the account's settled lines from the oldest
// fee in the evidence on. Empty when the evidence names no fee, so nothing is changed.
export async function liveFeeLeft(
  userId: string,
  evidence: unknown,
  // `through`: only lines dated on or before this day (the backfill reads the account as it was on the
  // day the message was marked sent, so a credit that came after still counts for the watch).
  { client = defaultClient, through }: { client?: PrismaClient; through?: string } = {},
): Promise<Map<string, number> | null> {
  const e = obj(evidence);
  const accountId = text(e.accountId);
  const dates = list(e.transactions)
    .map((r) => text(obj(r).date))
    .filter((d): d is string => !!d && ISO_DAY.test(d))
    .sort();
  if (!accountId || dates.length === 0) return null;
  const db = scopedFor(userId, client);
  const counted = await onlyCountedRows(await loadCounting(db));
  const rows = await db.transactions.findMany({
    where: {
      AND: [counted, { accountId }],
      pending: false,
      date: {
        // From well before the oldest fee in the evidence: a credit goes to the oldest fee still owing, so an
        // older open fee the message left out must be in the history the allocation runs over.
        gte: new Date(`${addDays(dates[0], -CHECK_LOOKBACK_DAYS)}T00:00:00Z`),
        ...(through ? { lte: new Date(`${through}T00:00:00Z`) } : {}),
      },
    },
    select: {
      id: true,
      date: true,
      amountCents: true,
      description: true,
      pfcDetailed: true,
      accountId: true,
    },
  });
  const left = new Map<string, number>();
  const nets = allocateFeeCredits(
    rows.map((t) => ({
      id: t.id,
      date: isoDay(t.date),
      amountCents: t.amountCents,
      description: t.description,
      pfc: t.pfcDetailed,
      accountId: t.accountId,
    })),
  );
  for (const net of nets) left.set(net.fee.id, net.leftCents);
  return left;
}

// The fees a bank-fees sheet lists, as the message lists them (the most recent MAX_FEE_LINES still
// open, with the total of the lines SHOWN), each with its transaction id; and the account. Null when
// the sheet has no fee lines (a card's annual fee only) or a line has no id to keep. What the fee
// refund watch (src/lib/prefill/fee-watch.ts) is made from: the same lines, so its expected amount is
// the message's own total.
export function listedFees(
  finding: FindingRow,
  live: ReadonlyMap<string, number> | null = null,
): {
  accountId: string;
  feeTxIds: string[];
  totalCents: number;
  // Each listed fee: its transaction id, day and open amount.
  fees: { id: string; date: string; cents: number }[];
} | null {
  if (annualFeeOnly(finding.evidence)) return null;
  const evidence = obj(finding.evidence);
  const accountId = text(evidence.accountId);
  if (!accountId) return null;
  const prepared = prepareExplainInput(
    { type: finding.type, evidence: finding.evidence, annualSavingsCents: null },
    { allCharges: true },
  ).input.charges;
  const lines = openFeeLines(evidence, prepared, live);
  if (!lines || lines.length === 0) return null;
  const shown = feeContext(lines)["fees.lines"]?.value as FeeLine[] | undefined;
  const ids = shown?.map((line) => line.txId);
  if (!shown || shown.length === 0 || !ids || ids.some((id) => !id)) return null;
  return {
    accountId,
    feeTxIds: ids as string[],
    totalCents: shown.reduce((sum, line) => sum + line.cents, 0),
    fees: shown.map((line) => ({ id: line.txId as string, date: line.date, cents: line.cents })),
  };
}

export async function loadBankContext(
  userId: string,
  finding: FindingRow,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<Loaded | null> {
  if (annualFeeOnly(finding.evidence)) return null;
  const evidence = obj(finding.evidence);
  const prepared = prepareExplainInput(
    { type: finding.type, evidence: finding.evidence, annualSavingsCents: null },
    { allCharges: true },
  ).input.charges;
  const lines = openFeeLines(
    evidence,
    prepared,
    await liveFeeLeft(userId, finding.evidence, { client }),
  );
  if (!lines || lines.length === 0) return null;

  const context = feeContext(lines);
  let subject: Loaded["subject"] = null;
  let aboutName: string | null = null;
  const accountId = text(evidence.accountId);
  if (accountId) {
    const account = await scopedFor(userId, client).accounts.findFirst({
      where: { id: accountId },
      select: {
        subtype: true,
        mask: true,
        item: { select: { id: true, institutionName: true } },
      },
    });
    if (account) {
      const phrase = accountPhrase(account.subtype, account.mask);
      if (phrase) context["account.phrase"] = { value: phrase, source: "bank" };
      const bank = text(account.item?.institutionName);
      if (bank) {
        context["bank.name"] = { value: bank, source: "bank" };
        aboutName = bank;
      }
      if (account.item) subject = { kind: "bank", key: account.item.id };
    }
  }
  return { context, subject, aboutName };
}
