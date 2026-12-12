import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { decrypt } from "@/lib/crypto";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { isoDay } from "@/lib/dates";
import { todayOf } from "@/lib/today";
import { isTrialUser } from "@/lib/trial-ids";
import { lifeOf, type Life } from "./check";
import { fillAccount } from "./template";

// What the letters pages show. The only place a letter's account number is decrypted, and only for a
// letter that still counts: an ended or expired one shows "on file" and its last four digits.

type Options = { client?: PrismaClient; now?: Date };

export type LetterRow = {
  id: string;
  vendorName: string;
  last4: string;
  businessName: string;
  life: Life;
  signedOn: string;
  lastDay: string;
  endedOn: string | null;
};

const SELECT = {
  id: true,
  vendorName: true,
  accountLast4: true,
  businessName: true,
  revokedAt: true,
  revokedOn: true,
  signedOn: true,
  expiresOn: true,
} as const;

type Picked = {
  id: string;
  vendorName: string;
  accountLast4: string;
  businessName: string;
  revokedAt: Date | null;
  revokedOn: Date | null;
  signedOn: Date;
  expiresOn: Date;
};

const rowOf = (letter: Picked, today: string): LetterRow => ({
  id: letter.id,
  vendorName: letter.vendorName,
  last4: letter.accountLast4,
  businessName: letter.businessName,
  life: lifeOf(letter, today),
  signedOn: isoDay(letter.signedOn),
  lastDay: isoDay(letter.expiresOn),
  endedOn: letter.revokedOn ? isoDay(letter.revokedOn) : null,
});

export async function listLetters(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<LetterRow[]> {
  if (isTrialUser(userId)) return [];
  const letters = await scopedFor(userId, client).permissionLetters.findMany({
    orderBy: { signedAt: "desc" },
    select: SELECT,
  });
  const today = await todayOf(userId, { client, now });
  return letters.map((letter) => rowOf(letter, today));
}

export type LetterView = LetterRow & {
  // The letter's words; the account number is in it only while the letter counts.
  text: string;
  signerName: string;
  signedAt: Date;
  textSha256: string;
  templateVersion: string;
};

// One letter, or null when it is not this person's. Reading it does not record that it was opened:
// that is the page's own effect (src/app/business/letters/letter-viewed.tsx).
export async function loadLetter(
  userId: string,
  id: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<LetterView | null> {
  if (isTrialUser(userId)) return null;
  const letter = await scopedFor(userId, client).permissionLetters.findFirst({
    where: { id },
    select: {
      ...SELECT,
      text: true,
      signerName: true,
      signedAt: true,
      textSha256: true,
      templateVersion: true,
      accountNumberEnc: true,
    },
  });
  if (!letter) return null;
  const today = await todayOf(userId, { client, now });
  const row = rowOf(letter, today);
  const number = row.life === "valid" ? decrypt(letter.accountNumberEnc) : "on file";
  return {
    ...row,
    text: fillAccount(letter.text, number),
    signerName: letter.signerName,
    signedAt: letter.signedAt,
    textSha256: letter.textSha256,
    templateVersion: letter.templateVersion,
  };
}

// The letter was opened to read or print: recorded by the page's effect, once.
export async function noteLetterViewed(
  userId: string,
  id: string,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  if (isTrialUser(userId)) return false;
  const letter = await scopedFor(userId, client).permissionLetters.findFirst({
    where: { id },
    select: { id: true, billId: true, vendorKey: true, accountLast4: true, templateVersion: true },
  });
  if (!letter) return false;
  await logAudit(
    { type: "user", id: userId },
    "business_letter_viewed",
    { type: "permission_letter", id },
    {
      bill_id: letter.billId,
      vendor_key: letter.vendorKey,
      account_last4: letter.accountLast4,
      template_version: letter.templateVersion,
    },
  );
  return true;
}

// A refused attempt to sign: the reason code only.
export async function noteLetterRefused(
  userId: string,
  billId: string,
  code: string,
): Promise<void> {
  await logAudit(
    { type: "user", id: userId },
    "business_letter_refused",
    { type: "business_bill", id: billId },
    {
      reason: code,
    },
  );
}
