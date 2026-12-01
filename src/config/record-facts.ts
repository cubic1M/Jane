// What Jane keeps to fill things in for a person (prefill system; src/lib/record/). A closed list:
// a key not named here cannot be stored, whatever a caller passes. Each key says what kind of value
// it holds (a name, an email or one of a list), which area of the record it belongs to and what it is
// about. The value rules live in src/lib/record/validate.ts and read these limits.
//
// Never stored, by design: card numbers, passwords, answers, one-time codes, bank account or routing
// numbers, SSN/ITIN/EIN or any government id, Plaid tokens, the text of a filled message, and anything
// about a sensitive category (src/lib/memory/sensitive.ts). The list below cannot name such a key
// (src/config/record-facts.test.ts fails on one), and the validators refuse such a value.

export const RECORD_AREAS = ["contact", "merchant", "bank"] as const;
export type RecordArea = (typeof RECORD_AREAS)[number];

// What a fact is about: the person themself ("self", no subject key), one merchant (its directory
// key) or one linked bank (our id for the item, never Plaid's).
export const RECORD_SUBJECT_KINDS = ["self", "merchant", "bank"] as const;
export type RecordSubjectKind = (typeof RECORD_SUBJECT_KINDS)[number];

// "told": the person typed or tapped it. "account": copied from their signed-in account when they
// tapped "Use my account name for this". A told value beats an account one.
export const RECORD_ORIGINS = ["told", "account"] as const;
export type RecordOrigin = (typeof RECORD_ORIGINS)[number];

export type RecordValueType = "name" | "email" | "choice";

export type RecordFactSpec = {
  area: RecordArea;
  subject: RecordSubjectKind;
  type: RecordValueType;
};

export const RECORD_FACTS = {
  "contact.full_name": { area: "contact", subject: "self", type: "name" },
  "contact.email": { area: "contact", subject: "self", type: "email" },
  // The name a person gives for one merchant's account is a fact about THAT merchant, never
  // contact.full_name.
  "merchant.account_holder_name": { area: "merchant", subject: "merchant", type: "name" },
  "merchant.account_email": { area: "merchant", subject: "merchant", type: "email" },
  "merchant.support_email": { area: "merchant", subject: "merchant", type: "email" },
  "bank.support_email": { area: "bank", subject: "bank", type: "email" },
} as const satisfies Record<string, RecordFactSpec>;

export type RecordFactKey = keyof typeof RECORD_FACTS;

export const RECORD_FACT_KEYS = Object.keys(RECORD_FACTS) as RecordFactKey[];

export const isRecordFactKey = (key: string): key is RecordFactKey =>
  Object.prototype.hasOwnProperty.call(RECORD_FACTS, key);

// A key may never contain one of these words (the registry test): the record is not a place for
// secrets, whatever a later key is called.
export const FORBIDDEN_KEY_WORDS = [
  "ssn",
  "account_number",
  "card",
  "password",
  "routing",
] as const;

export const RECORD_LIMITS = {
  // A merchant's directory key or a bank item's id.
  subjectKeyMaxChars: 80,
  // Rows one person may hold in one area, counted inside the write.
  rowsPerArea: 200,
  nameMinChars: 2,
  nameMaxChars: 80,
  // A name is a few words; a pasted sentence is more.
  nameMaxWords: 8,
  emailMaxChars: 254,
  // Any value with this many digits or more (separators stripped) is refused, whatever its type:
  // card numbers, account and routing numbers, an SSN and IBANs all have at least this many.
  digitsRefusedFrom: 8,
  // An email address is refused for digits only with a run this long in a row (see validate.ts).
  emailDigitRunRefusedFrom: 12,
} as const;

// How sure Jane is of a value: the person's own words are certain; a copy of their account's name
// is shown with "check it", so it is held lower.
export const RECORD_CONFIDENCE: Record<RecordOrigin, number> = { told: 100, account: 80 };

// A told fact (src/lib/memory/facts.ts, jane_preferences) that has a copy here: forgetting the told
// fact forgets these keys too, for every subject. Empty in v1, so the wiring exists before a
// mapping does; a later key that mirrors a told fact is added here, and the forget-every-door test
// proves it.
export const RECORD_KEYS_OF_TOLD: Record<string, readonly RecordFactKey[]> = {};

export const recordKeysFor = (toldFact: string): readonly RecordFactKey[] =>
  Object.prototype.hasOwnProperty.call(RECORD_KEYS_OF_TOLD, toldFact)
    ? RECORD_KEYS_OF_TOLD[toldFact]
    : [];

// How each fact reads on What Jane knows (/settings/memory): plain words, no advice.
export const RECORD_FACT_LABELS: Record<RecordFactKey, string> = {
  "contact.full_name": "Your name",
  "contact.email": "Your email",
  "merchant.account_holder_name": "Name on the account",
  "merchant.account_email": "Email on the account",
  "merchant.support_email": "Their support email",
  "bank.support_email": "Their support email",
};

// Where a value came from, in the person's words. A copy of their account's name or email is held
// lower and shown with "check it".
export const RECORD_ORIGIN_WORDS: Record<RecordOrigin, (type: RecordValueType) => string> = {
  told: () => "Your answer",
  account: (type) => (type === "email" ? "From your account email" : "From your account name"),
};
