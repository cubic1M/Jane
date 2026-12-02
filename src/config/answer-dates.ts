// Where an ISO day or month is NOT a date to rewrite (src/lib/jane-agent/answer-dates.ts).

// A JSON key whose string value is an address, a name or an identifier: left exactly as it is.
export const ADDRESS_KEY =
  /^(?:href|url|uri|link|path|file|filename|fileName|ref|reference|id|key|slug|route|page|address|anchor|number|code)$|(?:Href|Url|Uri|Link|Path|File|Filename|FileName|Ref|Id|Key|Slug|Route|Anchor)$/;

// Words that make a month or day after them part of a number, not a date: "Invoice 2026-11".
export const NUMBER_WORDS = [
  "invoice",
  "reference",
  "ref",
  "version",
  "order",
  "check",
  "card",
  "account",
  "id",
  "no",
  "number",
  "statement",
  "file",
  "receipt",
  "ticket",
  "case",
  "policy",
  "claim",
  "txn",
  "transaction",
  "confirmation",
  "batch",
  "build",
  "release",
  "v",
];
