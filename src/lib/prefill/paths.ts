import type { TaxFactKey } from "@/config/tax-facts";
import type { Entry } from "@/lib/prefill/types";

// The context paths each kind of subject can provide (design note, sections D and E). A typed
// registry: an entry may name only a path listed here for its subject, and the catalog test fails on
// any other. There are no loaders yet; the fixtures in src/lib/prefill/__fixtures__ stand in.
//
// `origin` is what the value is, which decides how the sheet labels it and whether it is counted:
//   bank       read from the person's own bank data: counted
//   answer     a value the person gave (or the loader read from their record): the loader says which,
//              told or bank; with no source given it is treated as a guess
//   reference  from Jane's own list (a company's published page, a team-reviewed address): shown
//              labelled, never counted
//   guess      worked out by Jane from a pattern: shown hedged and labelled, never counted

export type PathType =
  "text" | "money" | "date" | "list" | "lines" | "url" | "bool" | "count" | "papers";
export type PathOrigin = "bank" | "answer" | "reference" | "guess";
export type PathSpec = { type: PathType; origin: PathOrigin };

// The tax answers the "what you told Jane" part lists, by the key the tax record already holds them
// under (src/config/tax-facts.ts).
export const TOLD_TAX_KEYS = [
  "filing.status",
  "person.half_time",
  "person.degree_program",
  "person.postsecondary_years_before",
  "person.aotc_years_claimed",
] as const satisfies readonly TaxFactKey[];

export const CONTEXT_PATHS: Record<Entry["about"], Record<string, PathSpec>> = {
  merchant: {
    "merchant.name": { type: "text", origin: "bank" },
    "merchant.cancelUrl": { type: "url", origin: "reference" },
    // The company's own support page, when its directory row is this company (the whole-name rule).
    "merchant.supportUrl": { type: "url", origin: "reference" },
    "merchant.cancelSteps": { type: "list", origin: "reference" },
    "merchant.cancelSource": { type: "text", origin: "reference" },
    "merchant.cancelEmail": { type: "text", origin: "reference" },
    // Only when the team has reviewed it (merchants.reviewedAt); a suggested one is never used.
    "merchant.supportEmail": { type: "text", origin: "reference" },
    // apple | google | direct, guessed from the charge's descriptor.
    "merchant.billedVia": { type: "text", origin: "guess" },
    // The app store's own steps and its help page with the day it was read: only for a charge that
    // looks billed through that store (cancel-methods.ts APP_STORE_STEPS).
    "merchant.storeSteps": { type: "list", origin: "reference" },
    "merchant.storeSource": { type: "text", origin: "reference" },
    "stream.lastCharge": { type: "date", origin: "bank" },
    "stream.lastAmount": { type: "money", origin: "bank" },
    // A price rise (K1): the average of the charges before the latest, the latest, and its day. Read from
    // the finding's own stream.
    "price.before": { type: "money", origin: "bank" },
    "price.now": { type: "money", origin: "bank" },
    "price.rose_on": { type: "date", origin: "bank" },
    // A refund request (K2): the charges asked back (the EXTRA one for a double charge: one purchase
    // stays; the full-price one for a trial), their total (equal to the card's own figure), why they look
    // wrong (one of three closed sentences chosen by the kind of finding, never typed), and the day it was
    // cancelled (a charge after cancelling).
    "charges.lines": { type: "lines", origin: "bank" },
    "charges.total": { type: "money", origin: "bank" },
    "charges.why": { type: "text", origin: "reference" },
    "cancelled.on": { type: "date", origin: "bank" },
  },
  bank_account: {
    "bank.name": { type: "text", origin: "bank" },
    // "checking account ending in 4821": read from the account when the sheet is made, never stored.
    "account.phrase": { type: "text", origin: "bank" },
    "fees.lines": { type: "lines", origin: "bank" },
    "fees.total": { type: "money", origin: "bank" },
    "fees.shown": { type: "count", origin: "bank" },
    "fees.count": { type: "count", origin: "bank" },
    // "the 12 most recent of 14", present only when there are more fees than lines shown.
    "fees.capNote": { type: "text", origin: "bank" },
  },
  tax_year: {
    "tax.year": { type: "text", origin: "bank" },
    "papers.rows": { type: "papers", origin: "bank" },
    ...Object.fromEntries(
      TOLD_TAX_KEYS.map((key) => [`told.${key}`, { type: "text", origin: "answer" } as PathSpec]),
    ),
  },
};

export const pathSpec = (about: Entry["about"], path: string): PathSpec | null =>
  Object.prototype.hasOwnProperty.call(CONTEXT_PATHS[about], path)
    ? CONTEXT_PATHS[about][path]
    : null;
