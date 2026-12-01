import { ANNUAL_FEE_WORDS } from "@/config/found-policies";
import type { PrismaClient } from "@/generated/prisma/client";
import { scopedFor } from "@/lib/db-scoped";
import { db as defaultClient } from "@/lib/db";
import { prepareExplainInput } from "@/lib/explain-input";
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

export async function loadBankContext(
  userId: string,
  finding: FindingRow,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<Loaded | null> {
  if (annualFeeOnly(finding.evidence)) return null;
  const evidence = obj(finding.evidence);
  // The explain input's lines are in the evidence's order; the amounts' signs are read from the
  // evidence itself, because the explain input shows an amount without one and a credit set against
  // the fees is not a fee.
  const prepared = prepareExplainInput(
    { type: finding.type, evidence: finding.evidence, annualSavingsCents: null },
    { allCharges: true },
  ).input.charges;
  const rows = list(evidence.transactions).map(obj);
  const lines: FeeLine[] = prepared.flatMap((line, i): FeeLine[] => {
    const cents = wholeCents(rows[i]?.amountCents);
    return cents !== null && cents > 0 && ISO_DAY.test(line.date)
      ? [{ date: line.date, cents, label: line.kind ?? "fee" }]
      : [];
  });
  if (lines.length === 0) return null;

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
