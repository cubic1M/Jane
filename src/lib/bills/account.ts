import { createHmac } from "node:crypto";
import { ACCOUNT_LENGTH } from "@/config/bills";
import { currentKey } from "@/lib/keyring";

// An account number as one word: dashes and spaces dropped, upper case. Null when it is not
// 4 to 24 letters and digits (formats seen: 7 digits, 8, 265725882-00001, 13 to 17).
export function normalizeAccount(raw: string): { normalized: string; last4: string } | null {
  const normalized = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (!/^[A-Z0-9]+$/.test(normalized)) return null;
  if (normalized.length < ACCOUNT_LENGTH.min || normalized.length > ACCOUNT_LENGTH.max) return null;
  return { normalized, last4: normalized.slice(-4) };
}

// The label that makes this key a different key from every other use of the master key.
const HASH_LABEL = "jane/business-bills/account-hash/v1";

// What is stored in place of the account number: "h1:<key id>:<hex>". Grouping bills of one account
// needs only that two numbers are equal; the number itself is only in the encrypted file. The key
// is derived from the master key with a fixed label, and its id is in the value, so a rotation is
// seen (the hashes of the old key no longer equal the new ones) instead of silently splitting an
// account in two.
export function accountHash(normalized: string, key = currentKey()): string {
  const derived = createHmac("sha256", key.key).update(HASH_LABEL).digest();
  const hash = createHmac("sha256", derived).update(normalized).digest("hex");
  return `h1:${key.id}:${hash}`;
}
