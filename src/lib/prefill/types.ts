import type { RecordFactKey } from "@/config/record-facts";
import type { TaxFactKey } from "@/config/tax-facts";
import type { FindingType } from "@/generated/prisma/client";

// The prefill system's types (design note, section D). A fix is a short data entry: its blanks, the
// fact that fills each, and the words. The filler (fill.ts) turns an entry and what Jane knows into a
// sheet; nothing here reads a database.

// A condition over context paths. Closed on purpose: no comparison, no loop.
export type Cond =
  | { eq: [path: string, value: string | boolean] }
  | { has: string }
  | { not: Cond }
  | { all: Cond[] };

// Where a blank's value can come from, tried in this list and chosen by trust (fill.ts): a record
// fact (the person's own words or a copy of their account), a context path (bank data, Jane's own
// list, a guess), or the signed-in account's name or email.
export type FillFrom =
  | { from: "record"; key: RecordFactKey; about?: "self" | "subject" }
  | { from: "context"; path: string }
  | { from: "account"; field: "name" | "email" };

export type BlankFormat = "text" | "money" | "date" | "list";

export type Blank = {
  id: string;
  label: string;
  fill: FillFrom[];
  format?: BlankFormat;
  required: boolean;
  // Never filled from anything and never stored (a Social Security number): the person types it
  // themself, in their own copy.
  neverStore?: boolean;
  // Asked and counted only while this holds (a company's own support email is not asked for a charge
  // that looks billed through an app store, where the company does not end it).
  when?: Cond;
  ask?: {
    question: string;
    type: "choice" | "name" | "email";
    choices?: { label: string; value: string }[];
    // The record fact the answer is kept as. Left out where the sheet cannot store it (the person's
    // own name is changed only on What Jane knows).
    writes?: RecordFactKey;
    about?: "self" | "subject";
  };
};

// One line of a message. Dropped when a blank it uses (or lists in `needs`) is empty, or when its
// `when` is false. `tight`: no blank line before it (a sign-off and the name under it).
export type Line = { text: string; needs?: string[]; when?: Cond; tight?: boolean };

export type Part =
  | { kind: "link"; label: string; from: string; when?: Cond }
  // The only place a sentence may start with a verb (shown after the person's own Yes).
  // `lines` may be empty: the frame alone is then a hedged statement (an app-store charge: "Apple, not
  // the company, ends it").
  | { kind: "steps"; frame: string; sourceFrom?: string; when?: Cond; lines: string[] }
  | { kind: "message"; to?: string; subject: string; lines: Line[]; when?: Cond }
  | { kind: "papers"; title: string; note?: string }
  | { kind: "told"; title: string; note?: string; keys: TaxFactKey[] }
  | {
      kind: "fields";
      title: string;
      flag: "TAX_FORM_MAPPING";
      // `line` is read from the year's own form with its URL and read date, never from memory; null
      // until a builder has done that.
      fields: { blank: string; line: string | null }[];
    };

export type EntryCheck =
  | {
      kind: "outcome";
      watch: "charge_stops" | "fee_stops" | "fee_refund" | "bill_drops" | "refund";
    }
  | { kind: "papers_in_hand" }
  | null;

export type Entry = {
  id: string;
  version: number;
  title: string;
  kind: "email" | "form" | "steps";
  about: "merchant" | "bank_account" | "tax_year";
  leadsFrom: { findingTypes?: FindingType[]; taxRuleIds?: string[] };
  blanks: Blank[];
  parts: Part[];
  check: EntryCheck;
};

// What the loaders give the filler about the subject (fixtures stand in until they exist). Each path
// is named in CONTEXT_PATHS (paths.ts); a path with no value is simply absent.
// `txId` is the fee's own transaction row (never shown): the fee refund watch keeps which fees a message listed.
export type FeeLine = { date: string; cents: number; label: string; txId?: string };
export type PaperRow = { form: string; payer: string | null; usual: string | null };
export type ContextValue = string | number | boolean | string[] | FeeLine[] | PaperRow[];
// `source` is set by the loader for a value that is an answer (told) or read from the bank (bank);
// the other paths take theirs from the registry.
export type ContextEntry = { value: ContextValue; source?: "told" | "bank"; asOf?: string };
export type Context = Record<string, ContextEntry>;

export type RecordHit = { value: string; source: "told" | "account"; asOf: string | null };
// Reads one record fact: about the person ("self") or about the subject of the sheet.
export type RecordReader = (key: RecordFactKey, about: "self" | "subject") => RecordHit | null;

export type Account = { name: string | null; email: string | null };
export type Flags = { sample: boolean };

// Where a value on the sheet came from. Only told and bank are counted as filled.
export type Source = "told" | "bank" | "account" | "guess" | "reference";

export type FillInput = {
  // What the sheet is opened for (a finding id or a tax year), carried through.
  ref: string;
  record: RecordReader;
  context: Context;
  account: Account;
  flags: Flags;
  // The clock is never read: nothing in the entries needs it, and a sheet that did would change at
  // UTC midnight for the same person.
  now?: Date;
};

export type SheetBlank = {
  id: string;
  label: string;
  value: string | null;
  source: Source | null;
  asOf: string | null;
  // The person can change it (it has a question they can answer).
  editable: boolean;
};

export type Missing = {
  blankId: string;
  question: string;
  type: "choice" | "name" | "email";
  choices?: { label: string; value: string }[];
};

export type ToldRow = {
  key: TaxFactKey;
  label: string;
  value: string | null;
  source: Source | null;
  asOf: string | null;
};

export type RenderedPart =
  | { kind: "link"; label: string; url: string }
  | { kind: "steps"; frame: string; source: string | null; lines: string[] }
  | { kind: "message"; to: string | null; subject: string; body: string }
  | { kind: "papers"; title: string; note: string | null; rows: string[] }
  | { kind: "told"; title: string; note: string | null; rows: ToldRow[] }
  | {
      kind: "fields";
      title: string;
      demoLabel: string | null;
      rows: { label: string; line: string | null; value: string | null; neverStore: boolean }[];
    };

export type Sheet = {
  entryId: string;
  ref: string;
  // filled counts only told and bank values; account, guess and reference values are shown and
  // labelled, never counted. A neverStore blank is not in total.
  counts: { filled: number; total: number; told: number; bank: number };
  accountUsed: string[];
  blanks: SheetBlank[];
  missing: Missing[];
  parts: RenderedPart[];
  // The whole sheet as plain text, for "Save as text" and Copy.
  text: string;
};
