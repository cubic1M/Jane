import { addDays, daysBetween } from "@/lib/dates";

// Dates as a bill prints them, found by code in the bill's own text. A date drives a finding only when it
// is in the quoted sentence itself: the reader's own date is never trusted, only compared. A date printed
// without a year, or a range, gives none: "ends 3/15" does not say which March.

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};
const MONTH_WORD =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const iso = (y: number, m: number, d: number): string | null => {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
};
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

// Every printed form that carries a year: 2027-01-31, 2027/01/31, 1/31/2027, 1-31-2027, 1/31/27,
// Jan 31, 2027, January 31 2027, 31 Jan 2027, 31-Jan-2027, Jan-31-2027, with an ordinal ("31st") or a full
// stop after the month allowed. A number-only date is read the American way, as the slash form always was:
// the reader's own date has to be that one for the date to be found, so a bill printed the other way round
// is not found, never found wrong.
const WITH_YEAR: { pattern: RegExp; make: (m: RegExpMatchArray) => string | null }[] = [
  {
    pattern: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    make: (m) => iso(Number(m[1]), Number(m[2]), Number(m[3])),
  },
  {
    pattern: /(?<![\d/])(\d{4})\/(\d{1,2})\/(\d{1,2})(?![\d/])/g,
    make: (m) => iso(Number(m[1]), Number(m[2]), Number(m[3])),
  },
  {
    pattern: /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/g,
    make: (m) => iso(fullYear(m[3]), Number(m[1]), Number(m[2])),
  },
  {
    pattern: /(?<![\d-])(\d{1,2})-(\d{1,2})-(\d{4})(?![\d-])/g,
    make: (m) => iso(Number(m[3]), Number(m[1]), Number(m[2])),
  },
  {
    pattern: new RegExp(`(?<![\\d-])(\\d{1,2})-(${MONTH_WORD})\\.?-(\\d{4})(?![\\d-])`, "gi"),
    make: (m) => iso(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])),
  },
  {
    pattern: new RegExp(`(?<![\\w-])(${MONTH_WORD})\\.?-(\\d{1,2})-(\\d{4})(?![\\d-])`, "gi"),
    make: (m) => iso(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2])),
  },
  {
    pattern: new RegExp(
      `\\b(${MONTH_WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`,
      "gi",
    ),
    make: (m) => iso(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2])),
  },
  {
    pattern: new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_WORD})\\.?,?\\s+(\\d{4})\\b`,
      "gi",
    ),
    make: (m) => iso(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])),
  },
];

// A date written without its year: Mar 15, March 15th, 3/15.
const WITHOUT_YEAR = [
  new RegExp(
    `\\b${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?!,?\\s+\\d{4}\\b)(?!\\s*\\d)`,
    "gi",
  ),
  /(?<![\d/])\d{1,2}\/\d{1,2}(?![\d/])/g,
];

// All the dates with a year in a text, each once, in the order printed.
export function datesIn(text: string): string[] {
  const found: { at: number; date: string }[] = [];
  for (const { pattern, make } of WITH_YEAR) {
    for (const m of text.matchAll(pattern)) {
      const date = make(m);
      if (date) found.push({ at: m.index ?? 0, date });
    }
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.date))];
}

// Whether a text prints this month and day with no year after it: "Dec 5", "December 5th", "12/5".
const MONTH_PATTERNS = [
  "jan(?:uary)?",
  "feb(?:ruary)?",
  "mar(?:ch)?",
  "apr(?:il)?",
  "may",
  "june?",
  "july?",
  "aug(?:ust)?",
  "sept?(?:ember)?",
  "oct(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?",
];
export function printsMonthDay(text: string, month: number, day: number): boolean {
  const named = new RegExp(
    `\\b${MONTH_PATTERNS[month - 1]}\\.?\\s+0?${day}(?:st|nd|rd|th)?\\b(?!,?\\s*\\d{4}\\b)`,
    "i",
  );
  const numeric = new RegExp(`(?<![\\d/])0?${month}/0?${day}(?![\\d/])`);
  return named.test(text) || numeric.test(text);
}

// Whether a text writes some date without its year.
export const hasYearlessDate = (text: string): boolean => {
  // A date with a year is not "without": take those out first.
  let rest = text;
  for (const { pattern } of WITH_YEAR) rest = rest.replace(pattern, " ");
  return WITHOUT_YEAR.some((pattern) => new RegExp(pattern.source, pattern.flags).test(rest));
};

// The date a sentence is about: the reader's, only if it is the one date the sentence prints, with a year,
// and the sentence prints no date without one. Anything else (a range, two dates, "3/15") is none.
export function dateOfSentence(quote: string, readerDate: string | null): string | null {
  if (!readerDate) return null;
  const printed = datesIn(quote);
  if (printed.length !== 1 || printed[0] !== readerDate) return null;
  return hasYearlessDate(quote) ? null : readerDate;
}

// The period a line prints for itself ("Nov 18 - Dec 17", "11/18/2026 - 12/17/2026"), found in its own
// text. A year printed is used. A year not printed is taken from the bill's date: the start must be
// within PERIOD_NEAR_DAYS of it, and the end after the start by at most PERIOD_MAX_DAYS, in exactly one
// way, or there is no period.
const PERIOD_NEAR_DAYS = 62;
const PERIOD_MAX_DAYS = 62;
const PART = `(?:${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{1,2}\\/\\d{1,2}(?:\\/(?:\\d{4}|\\d{2}))?)`;
const RANGE = new RegExp(
  `(${PART})\\s*(?:[${"-\\u2013\\u2014"}]|to|through|thru)\\s*(${PART})`,
  "i",
);

type Part = { month: number; day: number; year: number | null };
function partOf(text: string): Part | null {
  const named = new RegExp(
    `^(${MONTH_WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?$`,
    "i",
  ).exec(text.trim());
  if (named) {
    return {
      month: MONTHS[named[1].toLowerCase()],
      day: Number(named[2]),
      year: named[3] ? Number(named[3]) : null,
    };
  }
  const numeric = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(text.trim());
  if (numeric) {
    return {
      month: Number(numeric[1]),
      day: Number(numeric[2]),
      year: numeric[3] ? fullYear(numeric[3]) : null,
    };
  }
  return null;
}

export function periodOfLine(
  quote: string,
  billDate: string | null,
): { start: string; end: string } | null {
  const range = RANGE.exec(quote);
  if (!range || !billDate) return null;
  const [from, to] = [partOf(range[1]), partOf(range[2])];
  if (!from || !to) return null;
  const billYear = Number(billDate.slice(0, 4));
  const starts = (from.year ? [from.year] : [billYear - 1, billYear, billYear + 1])
    .map((y) => iso(y, from.month, from.day))
    .filter((d): d is string => d !== null)
    .filter((d) => from.year !== null || Math.abs(daysBetween(billDate, d)) <= PERIOD_NEAR_DAYS);
  const ways = starts.flatMap((start) =>
    (to.year ? [to.year] : [Number(start.slice(0, 4)), Number(start.slice(0, 4)) + 1])
      .map((y) => iso(y, to.month, to.day))
      .filter(
        (end): end is string =>
          end !== null && end >= start && end <= addDays(start, PERIOD_MAX_DAYS),
      )
      .map((end) => ({ start, end })),
  );
  return ways.length === 1 ? ways[0] : null;
}
