import type { RecordFactKey } from "@/config/record-facts";
import { feeContext } from "@/lib/prefill/fee-lines";
import type { Context, FeeLine, FillInput, RecordHit, RecordReader } from "@/lib/prefill/types";

// Made-up people for the prefill tests; fixtures stand in for the loaders that do not exist yet.

export const readerOf = (held: Partial<Record<RecordFactKey, RecordHit>>): RecordReader => {
  return (key) => held[key] ?? null;
};
export const told = (value: string, asOf = "2026-10-03"): RecordHit => ({
  value,
  source: "told",
  asOf,
});
export const copied = (value: string, asOf = "2026-10-03"): RecordHit => ({
  value,
  source: "account",
  asOf,
});

const base = { flags: { sample: false } } as const;

// Priya taps Yes on "Streamflix, $15.49 a month, last charged Nov 3".
export const streamflixContext: Context = {
  "merchant.name": { value: "Streamflix", source: "bank" },
  "merchant.cancelUrl": { value: "https://www.streamflix.example/account/cancel" },
  "merchant.cancelSteps": {
    value: ["Sign in at the link above.", "Open Membership.", "Choose End membership."],
  },
  "merchant.cancelSource": { value: "Streamflix's help page, read Nov 20, 2026" },
  "stream.lastCharge": { value: "2026-11-03", source: "bank" },
  "stream.lastAmount": { value: 1549, source: "bank" },
};

export const priya = (over: Partial<FillInput> = {}): FillInput => ({
  ...base,
  ref: "finding-priya",
  record: readerOf({
    "contact.full_name": told("Priya Raman"),
    "merchant.account_email": told("priya@example.com", "2026-11-14"),
  }),
  context: streamflixContext,
  account: { name: "Priya R.", email: "priya.login@example.com" },
  ...over,
});

export const fee = (date: string, cents: number, label = "overdraft fee"): FeeLine => ({
  date,
  cents,
  label,
});

// Noor taps Yes on "Streamflix went up from $15.49 to $17.99" (K1).
export const priceRiseContext: Context = {
  "merchant.name": { value: "Streamflix", source: "bank" },
  "merchant.billedVia": { value: "direct" },
  "merchant.supportUrl": { value: "https://help.streamflix.example" },
  "stream.lastCharge": { value: "2026-11-03", source: "bank" },
  "stream.lastAmount": { value: 1799, source: "bank" },
  "price.before": { value: 1549, source: "bank" },
  "price.now": { value: 1799, source: "bank" },
  "price.rose_on": { value: "2026-11-03", source: "bank" },
};
export const noor = (over: Partial<FillInput> = {}): FillInput => ({
  ...base,
  ref: "finding-noor",
  record: readerOf({ "contact.full_name": told("Noor Haddad") }),
  context: priceRiseContext,
  account: { name: "Noor H.", email: "noor.login@example.com" },
  ...over,
});

// Owen taps Yes on "Gadget Shop charged you twice" (K2): one purchase stays, the extra is asked back.
export const refundContext: Context = {
  "merchant.name": { value: "Gadget Shop", source: "bank" },
  "merchant.billedVia": { value: "direct" },
  "charges.lines": {
    value: [{ date: "2026-10-02", cents: 4999, label: "the second charge" }],
    source: "bank",
  },
  "charges.total": { value: 4999, source: "bank" },
  "charges.why": { value: "It looks like I was charged twice for one purchase." },
};
export const owen = (over: Partial<FillInput> = {}): FillInput => ({
  ...base,
  ref: "finding-owen",
  record: readerOf({ "contact.full_name": told("Owen Park") }),
  context: refundContext,
  account: { name: "Owen P.", email: "owen.login@example.com" },
  ...over,
});

// Marcus taps Yes on "$68.00 of overdraft fees at Harbor Credit Union".
export const marcusFees = [fee("2026-10-09", 3400), fee("2026-10-21", 3400)];
export const harborContext = (fees: readonly FeeLine[] = marcusFees): Context => ({
  "bank.name": { value: "Harbor Credit Union", source: "bank" },
  "account.phrase": { value: "checking account ending in 4821", source: "bank" },
  ...feeContext(fees),
});

export const marcus = (over: Partial<FillInput> = {}): FillInput => ({
  ...base,
  ref: "finding-marcus",
  record: readerOf({ "contact.full_name": told("Marcus Lee") }),
  context: harborContext(),
  account: { name: null, email: null },
  ...over,
});

// Lena opens "Papers you may be asked for" from her tax card.
export const lenaContext: Context = {
  "tax.year": { value: "2026", source: "bank" },
  "papers.rows": {
    value: [
      { form: "1098-T", payer: "Westbrook University", usual: "Jan 31" },
      { form: "W-2", payer: "Brightline Labs", usual: "Jan 31" },
    ],
  },
  "told.filing.status": { value: "single", source: "told", asOf: "2026-09-12" },
  "told.person.half_time": { value: true, source: "told", asOf: "2026-09-12" },
  "told.person.degree_program": { value: "undergrad", source: "bank", asOf: "2026-09-12" },
};

export const lena = (over: Partial<FillInput> = {}): FillInput => ({
  ...base,
  ref: "2026",
  record: readerOf({}),
  context: lenaContext,
  account: { name: "Lena Ortiz", email: "lena@example.com" },
  ...over,
});
