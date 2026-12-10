import { ACCOUNT_LENGTH, MIN_ACCOUNT_DIGITS } from "@/config/bills";
import { keyedHash, type HashKey } from "@/lib/crypto";

// An account number as one word: dashes and spaces dropped, upper case. Null when it is not
// 4 to 24 letters and digits (formats seen: 7 digits, 8, 265725882-00001, 13 to 17).
export function normalizeAccount(raw: string): { normalized: string; last4: string } | null {
  const normalized = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (!/^[A-Z0-9]+$/.test(normalized)) return null;
  if (normalized.length < ACCOUNT_LENGTH.min || normalized.length > ACCOUNT_LENGTH.max) return null;
  // A number has digits: NONE, NULL and TBD0 are the bill saying it has no account number.
  if ((normalized.match(/\d/g) ?? []).length < MIN_ACCOUNT_DIGITS) return null;
  return { normalized, last4: normalized.slice(-4) };
}

// The label that makes this key a different key from every other use of the master key.
const HASH_LABEL = "jane/business-bills/account-hash/v1";

// What is stored in place of the account number: "h1:<key id>:<hex>" (src/lib/crypto.ts keyedHash).
// Grouping the bills of one account needs only that two numbers are equal; the number itself is only
// in the encrypted file. A later case that needs the full number has to read it from there. The vendor is
// part of what is hashed: two providers' accounts with the same number are two accounts.
export const accountHash = (normalized: string, vendorKey: string, key?: HashKey): string =>
  keyedHash(HASH_LABEL, `${vendorKey}:${normalized}`, key);
