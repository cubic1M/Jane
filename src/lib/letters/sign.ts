import { timingSafeEqual } from "node:crypto";
import { JANE_DETAILS, LETTER_DAYS, LETTER_VERSION } from "@/config/letter";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { accountHash, normalizeAccount } from "@/lib/bills/account";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { addDays } from "@/lib/dates";
import { encrypt } from "@/lib/crypto";
import { todayOf } from "@/lib/today";
import { trackQuietly } from "@/lib/track-quietly";
import { isTrialUser } from "@/lib/trial-ids";
import type { LetterInput } from "./parse";
import { fillAccount, letterText, sha256, type LetterFields } from "./template";

// Signing a permission letter. The owner is shown the whole letter first (preview); signing carries the
// hash of the letter they were shown, and refuses if the words or the days it would sign are not those.
// Nothing here contacts anyone or calls Claude.

export type Refusal = {
  ok: false;
  // A short code, never free text: trial, no_bill, bill_unusable, wrong_account, already_valid, changed.
  code: "trial" | "no_bill" | "bill_unusable" | "wrong_account" | "already_valid" | "changed";
  message: string;
  // The letter that already stands, for already_valid.
  letterId?: string;
};

const MESSAGES: Record<Refusal["code"], string> = {
  trial: "Letters are not available here.",
  no_bill: "That bill was not found.",
  bill_unusable:
    "Jane could not read an account number and a company from this bill, so a letter cannot be written for it.",
  wrong_account: "That is not the account number on this bill.",
  already_valid: "A letter for this account already stands.",
  changed: "The letter changed since you read it. Please read it again.",
};
const refuse = (code: Refusal["code"], letterId?: string): Refusal => ({
  ok: false,
  code,
  message: MESSAGES[code],
  ...(letterId ? { letterId } : {}),
});

type Options = { client?: PrismaClient; now?: Date };

// What the bill gives the letter, or why it cannot.
async function billFor(userId: string, billId: string, client: PrismaClient) {
  const db = scopedFor(userId, client);
  const bill = await db.businessBills.findFirst({
    where: { id: billId },
    select: {
      id: true,
      businessId: true,
      status: true,
      vendorKey: true,
      vendorNameOnBill: true,
      accountHash: true,
      accountLast4: true,
    },
  });
  if (!bill) return null;
  const services = await db.businessBillServices.findMany({
    where: { billId },
    select: { serviceAddress: true },
  });
  const addresses = [
    ...new Set(services.map((s) => s.serviceAddress?.trim()).filter((a): a is string => !!a)),
  ];
  const business = await db.businesses.findFirst({
    where: { id: bill.businessId },
    select: { name: true },
  });
  return { bill, serviceAddress: addresses.length === 1 ? addresses[0] : null, business };
}

// What the form is prefilled with, or null when the bill is not this person's (a missing page).
export async function startOf(
  userId: string,
  billId: string,
  { client = defaultClient }: Options = {},
) {
  if (isTrialUser(userId)) return null;
  const found = await billFor(userId, billId, client);
  if (!found) return null;
  const { bill } = found;
  const me = await scopedFor(userId, client).me.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  const usable = bill.status === "read" && !!bill.vendorKey && !!bill.accountHash;
  return {
    billId: bill.id,
    usable,
    vendorName: bill.vendorNameOnBill ?? "",
    last4: bill.accountLast4 ?? "",
    serviceAddress: found.serviceAddress ?? "",
    businessName: found.business?.name ?? "",
    email: me?.email ?? "",
  };
}

const sameHash = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export type Prepared = {
  ok: true;
  // The letter as it will be signed, with the signature slot blank, and the number where its token
  // stood. This is what the owner reads; `seen` is its hash.
  shown: string;
  seen: string;
  // Everything the signing needs.
  fields: LetterFields;
  normalized: string;
  hash: string;
  billId: string;
  businessId: string;
  vendorKey: string;
  last4: string;
  signInEmail: string;
};

// The letter for this input: checks the bill is theirs and the typed number is its number.
export async function prepareLetter(
  userId: string,
  input: LetterInput,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<Prepared | Refusal> {
  if (isTrialUser(userId)) return refuse("trial");
  const found = await billFor(userId, input.billId, client);
  if (!found) return refuse("no_bill");
  const { bill } = found;
  if (bill.status !== "read" || !bill.vendorKey || !bill.accountHash || !bill.accountLast4)
    return refuse("bill_unusable");
  const typed = normalizeAccount(input.accountNumber);
  const typedHash = typed ? accountHash(typed.normalized, bill.vendorKey) : "";
  if (!typed || !sameHash(typedHash, bill.accountHash)) return refuse("wrong_account");
  const today = await todayOf(userId, { client, now });
  const me = await scopedFor(userId, client).me.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  const fields: LetterFields = {
    signerName: input.signerName,
    signerTitle: input.signerTitle,
    businessName: input.businessName,
    businessAddress: input.businessAddress,
    vendorName: bill.vendorNameOnBill ?? "your provider",
    last4: bill.accountLast4,
    serviceAddress: input.serviceAddress === "" ? null : input.serviceAddress,
    phone: input.phone,
    email: input.email,
    signedOn: today,
    lastDay: addDays(today, LETTER_DAYS - 1),
    agent: { ...JANE_DETAILS },
    signature: "",
  };
  const shown = fillAccount(letterText(fields), typed.normalized);
  return {
    ok: true,
    shown,
    seen: sha256(shown),
    fields,
    normalized: typed.normalized,
    hash: typedHash,
    billId: bill.id,
    businessId: bill.businessId,
    vendorKey: bill.vendorKey,
    last4: bill.accountLast4,
    signInEmail: me?.email ?? "",
  };
}

export type Signed = { ok: true; id: string } | Refusal;

// Signs: the same checks, the letter as shown must be the one the owner saw, no other letter for the
// account may stand, and the record is written whole.
export async function signLetter(
  userId: string,
  input: LetterInput,
  options: Options = {},
): Promise<Signed> {
  const client = options.client ?? defaultClient;
  const now = options.now ?? new Date();
  const prepared = await prepareLetter(userId, input, { client, now });
  if (!prepared.ok) return prepared;
  if (!sameHash(prepared.seen, input.seen)) return refuse("changed");

  const fields = { ...prepared.fields, signature: input.signature };
  const text = letterText(fields);
  const textSha256 = sha256(fillAccount(text, prepared.normalized));
  const hash = prepared.hash;
  const today = fields.signedOn;

  const made = await personTransaction(
    userId,
    async (tx) => {
      // Two signings of one account at the same moment would each find none standing.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`letters:${userId}`}, 0))::text`;
      const standing = await tx.permissionLetter.findFirst({
        where: {
          userId,
          vendorKey: prepared.vendorKey,
          accountHash: hash,
          revokedAt: null,
          expiresOn: { gte: new Date(`${today}T00:00:00Z`) },
        },
        select: { id: true },
      });
      if (standing) return { standing: standing.id };
      const row = await tx.permissionLetter.create({
        data: {
          userId,
          businessId: prepared.businessId,
          billId: prepared.billId,
          vendorKey: prepared.vendorKey,
          vendorName: fields.vendorName,
          accountHash: hash,
          accountLast4: prepared.last4,
          accountNumberEnc: encrypt(prepared.normalized),
          businessName: fields.businessName,
          businessAddress: fields.businessAddress,
          serviceAddress: fields.serviceAddress,
          signerName: fields.signerName,
          signerTitle: fields.signerTitle,
          signerSignInEmail: prepared.signInEmail,
          contactPhone: fields.phone,
          contactEmail: fields.email,
          agentLegalName: fields.agent.legalName,
          agentAddress: fields.agent.address,
          agentPhone: fields.agent.phone,
          agentEmail: fields.agent.email,
          templateVersion: LETTER_VERSION,
          text,
          textSha256,
          signedAt: now,
          signedOn: new Date(`${today}T00:00:00Z`),
          expiresOn: new Date(`${fields.lastDay}T00:00:00Z`),
        },
        select: { id: true },
      });
      return { id: row.id };
    },
    client,
  );
  if ("standing" in made) return refuse("already_valid", made.standing);

  await logAudit(
    { type: "user", id: userId },
    "business_letter_signed",
    { type: "permission_letter", id: made.id },
    {
      bill_id: prepared.billId,
      vendor_key: prepared.vendorKey,
      account_last4: prepared.last4,
      template_version: LETTER_VERSION,
    },
  );
  await trackQuietly(userId, "business_letter_signed", { vendor_key: prepared.vendorKey });
  return { ok: true, id: made.id };
}

export type Ended = { ok: true; already: boolean } | { ok: false };

// Ends a letter at once: the moment and the person's own day. Ending an ended letter changes nothing.
export async function endLetter(
  userId: string,
  letterId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<Ended> {
  const db = scopedFor(userId, client);
  const letter = await db.permissionLetters.findFirst({
    where: { id: letterId },
    select: { id: true, billId: true, vendorKey: true, accountLast4: true, revokedAt: true },
  });
  if (!letter) return { ok: false };
  const today = await todayOf(userId, { client, now });
  const changed = await db.permissionLetters.updateMany({
    where: { id: letterId, revokedAt: null },
    data: { revokedAt: now, revokedOn: new Date(`${today}T00:00:00Z`) },
  });
  if (changed.count === 1) {
    await logAudit(
      { type: "user", id: userId },
      "business_letter_ended",
      { type: "permission_letter", id: letterId },
      {
        bill_id: letter.billId,
        vendor_key: letter.vendorKey,
        account_last4: letter.accountLast4,
      },
    );
    await trackQuietly(userId, "business_letter_ended", { vendor_key: letter.vendorKey });
  }
  return { ok: true, already: changed.count === 0 };
}
