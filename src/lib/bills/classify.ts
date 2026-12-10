import {
  DISCOUNT_WORDS,
  HEADING_WORDS,
  LATE_FEE_WORDS,
  TAX_WORDS,
  type ChargeClass,
  type ClassSource,
} from "@/config/bills";
import { VENDOR_FEES } from "@/config/bill-fees";
import { squash } from "./text";
import { isPayment } from "./validate";

// What a charge line is, worked out by code and never by the reader (which only copies). The first of
// these that fits wins, and which one decided is kept: it sets how sure a finding built on the line
// can be.
//   1. a negative amount: a payment, a discount or a credit;
//   2. the provider's own fee list, for the vendor the bill is from (src/config/bill-fees.ts);
//   3. words in the line's own label: a late fee, a government tax;
//   4. the heading the bill puts it under ("Surcharges & fees"): weak, and the bill's own word;
//   5. the heading's other words: monthly, one-time, usage, equipment.
// A label that is on no list and under no heading that says "fee" is never called a company fee: Jane
// would rather miss one than name a tax a fee.

export type Classified = {
  chargeClass: ChargeClass;
  source: ClassSource;
  // The provider's page that says what this fee is, when the fee list decided it.
  sourceUrl: string | null;
  // Whether that page was read (true) or only seen as a search summary (false); null off the list.
  pageRead: boolean | null;
};

const late = new RegExp(LATE_FEE_WORDS, "i");
const tax = new RegExp(TAX_WORDS, "i");
const discount = new RegExp(DISCOUNT_WORDS, "i");
const heading = {
  fee: new RegExp(HEADING_WORDS.fee, "i"),
  tax: new RegExp(HEADING_WORDS.tax, "i"),
  recurring: new RegExp(HEADING_WORDS.recurring, "i"),
  oneTime: new RegExp(HEADING_WORDS.oneTime, "i"),
  usage: new RegExp(HEADING_WORDS.usage, "i"),
  equipment: new RegExp(HEADING_WORDS.equipment, "i"),
};

// A label as one word, with what providers add or drop from the same fee's name taken off:
// "Fed" for "Federal", and a closing "Fee", "Charge" or "Surcharge".
export function feeKey(label: string): string {
  return squash(label)
    .replace(/^fed(?!eral)/, "federal")
    .replace(/(surcharges?|charges?|fees?)$/, "");
}

// The provider's own entry for a label, if its list has one.
export function feeEntryFor(vendorKey: string | null, label: string) {
  const key = feeKey(label);
  return key && vendorKey
    ? (VENDOR_FEES[vendorKey] ?? []).find((e) => feeKey(e.label) === key)
    : undefined;
}

const own = (chargeClass: ChargeClass, source: ClassSource): Classified => ({
  chargeClass,
  source,
  sourceUrl: null,
  pageRead: null,
});

export type ClassifyInput = {
  description: string;
  sectionHeading: string;
  amountCents: number;
};

export function classifyLine(line: ClassifyInput, vendorKey: string | null): Classified {
  const { description, sectionHeading, amountCents } = line;
  if (amountCents < 0) {
    if (isPayment(description, sectionHeading, amountCents)) return own("payment", "words");
    return own(discount.test(description) ? "discount" : "credit", "words");
  }

  const entries = vendorKey ? (VENDOR_FEES[vendorKey] ?? []) : [];
  const key = feeKey(description);
  const listed = key ? entries.find((entry) => feeKey(entry.label) === key) : undefined;
  if (listed) {
    return {
      chargeClass: listed.class,
      source: "label_list",
      sourceUrl: listed.url,
      pageRead: listed.read,
    };
  }

  if (late.test(description)) return own("late_fee", "words");
  if (tax.test(description)) return own("tax", "words");
  // The bill's own heading is its word, not the provider's: a line under "Fees" or "Surcharges" is not
  // called a company fee on that alone (it is counted as one Jane could not place).
  if (heading.fee.test(sectionHeading) && !heading.tax.test(sectionHeading)) {
    return own("unlisted_fee", "heading");
  }
  // A heading that says only "Taxes ..." (a bill that groups its fees under it) does not make a
  // government tax of what the provider's own list or words did not say.
  if (heading.tax.test(sectionHeading)) return own("pass_through", "heading");
  if (heading.usage.test(sectionHeading)) return own("usage", "heading");
  if (heading.equipment.test(sectionHeading) || heading.equipment.test(description)) {
    return own("equipment", "heading");
  }
  if (heading.oneTime.test(sectionHeading)) return own("one_time", "heading");
  if (heading.recurring.test(sectionHeading)) return own("recurring", "heading");
  return own("other", "heading");
}
