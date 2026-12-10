import { VENDORS, type Vendor } from "@/config/bills";
import { squash, tokens } from "./text";

// The vendor a bill's own name stands for, or null. The WHOLE printed name must be one of the vendor's
// aliases once it is cut down to letters and digits, and once a closing company word (LLC, Inc, Corp,
// USA...) is taken off: "AT&T Mobility LLC" is AT&T, but "Charter Oak Telephone" is not Spectrum and
// "Verizon Connect" is not Verizon. A name that merely contains an alias is not that vendor.
const COMPANY_WORDS = new Set([
  "llc",
  "inc",
  "incorporated",
  "corp",
  "corporation",
  "co",
  "company",
  "ltd",
  "lp",
  "llp",
  "usa",
  "us",
]);

export function resolveVendor(nameOnBill: string): Vendor | null {
  const words = tokens(nameOnBill);
  while (words.length > 1 && COMPANY_WORDS.has(words[words.length - 1])) words.pop();
  // "AT&T" is the words "at" and "t": cut down to letters and digits it is one word, as an alias is.
  const whole = squash(words.join(""));
  if (!whole) return null;
  const found = VENDORS.filter((vendor) => vendor.aliases.includes(whole));
  return found.length === 1 ? found[0] : null;
}
