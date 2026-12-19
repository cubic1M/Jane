import { randomInt } from "node:crypto";

// A test identity for Alpaca's sandbox (spec step 302): invented names, a new @example.com address
// each time, a Social Security number SSA never issues, an invented date of birth, and invented
// bank numbers. Never a real person's data, not even a sample person's: what a signed-in person is
// called never reaches Alpaca. Made when an account is opened and sent once; nothing here is
// stored, logged or put in a move's details.
//
// The number: SSA never issues an area of 000, 666 or the 900s (POMS RM 10201.035, effective
// 2011-06-23), and Alpaca refuses 000 and 666 with a 422 (Data Validations, updated 2026-11-24), so
// the 900s are the only never-issued areas Alpaca takes. Alpaca also refuses a group of 00, a serial
// of 0000, one digit throughout and a straight run up or down. The IRS gives real people numbers
// in the 900s too, told apart by the group (the middle two digits): ITINs in 50-65, 70-88, 90-92
// and 94-99 and ATINs in 93 (IRS Publication 4757, and IRM 3.21.263 for the ITIN groups), and
// IRSNs, whose group is an IRS campus code (IRM 2.4.59), in 01-10, 17-19, 28-29, 37-39, 49, 66 and
// 89 by a tax-software vendor's published list, not the IRS's own (a founder checks it). So the
// group is only ever one of these, which no IRS number is known to use; Alpaca refuses none of
// them.
export const TEST_GROUPS: readonly number[] = [
  ...[11, 12, 13, 14, 15, 16],
  ...[20, 21, 22, 23, 24, 25, 26, 27],
  ...[30, 31, 32, 33, 34, 35, 36],
  ...[40, 41, 42, 43, 44, 45, 46, 47, 48],
  ...[67, 68, 69],
];

// Picks a whole number in [0, below). Tests hand in their own.
export type Pick = (below: number) => number;
const fromCrypto: Pick = (below) => randomInt(below);

const GIVEN = ["Avery", "Briar", "Corin", "Darby", "Ellis", "Fennel", "Greer", "Hollis"];
const FAMILY = ["Sandboxer", "Testfield", "Mockbury", "Stubworth", "Fixtureton", "Dryrunner"];

// The address in Alpaca's own documented example (Create an Account, updated 2026-12-08).
const ADDRESS = {
  street_address: ["123 Main Street"],
  city: "San Mateo",
  state: "CA",
  postal_code: "94401",
  country: "USA",
} as const;

export type TestIdentity = {
  givenName: string;
  familyName: string;
  email: string;
  taxId: string;
  dateOfBirth: string;
  address: typeof ADDRESS;
};

const digits = (count: number, pick: Pick) =>
  Array.from({ length: count }, () => String(pick(10))).join("");
const pad = (value: number, width: number) => String(value).padStart(width, "0");

// Alpaca's checks on a USA_SSN (Data Validations), SSA's never-issued 900s, and a group no IRS
// number is known to use (TEST_GROUPS).
export function isTestSsn(ssn: string): boolean {
  const plain = ssn.replaceAll("-", "");
  if (!/^\d{9}$/.test(plain)) return false;
  const [area, group, serial] = [plain.slice(0, 3), plain.slice(3, 5), plain.slice(5)];
  if (!area.startsWith("9") || group === "00" || serial === "0000") return false;
  if (!TEST_GROUPS.includes(Number(group))) return false;
  if (new Set(plain).size === 1) return false;
  const steps = [...plain].slice(1).map((d, i) => Number(d) - Number(plain[i]));
  return !steps.every((step) => step === 1) && !steps.every((step) => step === -1);
}

// Every number made this way passes isTestSsn, whatever is picked: a group of TEST_GROUPS is never
// 00, a serial from 0001 is never 0000, and with none of those groups can the nine digits be one
// digit throughout (that needs 99) or a straight run (up from 9 can't be, down needs 65).
export function testSsn(pick: Pick = fromCrypto): string {
  const group = TEST_GROUPS[pick(TEST_GROUPS.length)]!;
  return `${900 + pick(100)}-${pad(group, 2)}-${pad(1 + pick(9999), 4)}`;
}

export function testIdentity(pick: Pick = fromCrypto): TestIdentity {
  const year = 1960 + pick(36);
  return {
    givenName: GIVEN[pick(GIVEN.length)]!,
    familyName: FAMILY[pick(FAMILY.length)]!,
    // A new address each time: Alpaca answers 409 to one it has seen.
    email: `sandbox-${digits(12, pick)}@example.com`,
    taxId: testSsn(pick),
    dateOfBirth: `${year}-${pad(1 + pick(12), 2)}-${pad(1 + pick(28), 2)}`,
    address: ADDRESS,
  };
}

// An ABA routing number's check: 3, 7 and 1 times its digits, in turn, add up to a multiple of 10.
export function routingNumberValid(routing: string): boolean {
  if (!/^\d{9}$/.test(routing)) return false;
  const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  const sum = [...routing].reduce((total, d, i) => total + Number(d) * weights[i]!, 0);
  return sum % 10 === 0;
}

// Invented bank numbers in a valid format (Alpaca: "In sandbox, this still must be a valid
// format"): a routing number starting with a Federal Reserve district (01 to 12) whose check digit
// holds, and a 12-digit account number.
export function testBankNumbers(pick: Pick = fromCrypto): { routing: string; account: string } {
  const first8 = `${pad(1 + pick(12), 2)}${digits(6, pick)}`;
  const weights = [3, 7, 1, 3, 7, 1, 3, 7];
  const sum = [...first8].reduce((total, d, i) => total + Number(d) * weights[i]!, 0);
  return {
    routing: `${first8}${(10 - (sum % 10)) % 10}`,
    account: `${1 + pick(9)}${digits(11, pick)}`,
  };
}
