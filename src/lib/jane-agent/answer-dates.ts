import { ADDRESS_KEY, NUMBER_WORDS } from "@/config/answer-dates";

// Dates in the chat read the way the pages write them ("Dec 1, 2025"), never as 2025-12-01. Two
// separate jobs, neither a regex over a whole serialized result:
// - what Claude is SENT: a date VALUE (a JSON string that is entirely an ISO day or month, under a
//   key that is not an address or an id) is converted where the result is read; every other string
//   is left as it is, so "/close/2026-11" and "statement 2026-11.csv" reach Claude byte for byte;
// - what the person is SHOWN: an ISO day or month standing alone as a word in prose, never inside
//   an address, a path, a file name or a number. When unsure it is LEFT: a stray ISO date is ugly,
//   a changed link or reference number is wrong. Pure string work: a day is never moved by a time zone.

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const WHOLE_DAY = /^((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const WHOLE_MONTH = /^((?:19|20)\d{2})-(0[1-9]|1[0-2])$/;

// "2025-12-01" as "Dec 1, 2025".
export function pageDate(year: string, month: string, day: string): string {
  return `${MONTH_ABBR[Number(month) - 1]} ${Number(day)}, ${year}`;
}

// A string that is entirely an ISO day or month, in the page's words; null for anything else.
export function pageDateValue(value: string): string | null {
  const day = WHOLE_DAY.exec(value);
  if (day) return pageDate(day[1], day[2], day[3]);
  const month = WHOLE_MONTH.exec(value);
  return month ? `${MONTH_ABBR[Number(month[2]) - 1]} ${month[1]}` : null;
}

function convertValues(value: unknown, key: string): unknown {
  if (typeof value === "string")
    return ADDRESS_KEY.test(key) ? value : (pageDateValue(value) ?? value);
  if (Array.isArray(value)) return value.map((v) => convertValues(v, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, convertValues(v, k)]));
  }
  return value;
}

// A tool's JSON result as Claude reads it: its date values in the page's words, every other
// string (an address, a file name, a note) exactly as it was. Text that is not JSON is unchanged.
export function pageDatesInJson(content: string): string {
  try {
    return JSON.stringify(convertValues(JSON.parse(content), ""));
  } catch {
    return content;
  }
}

// An address or a path in prose: from "http", "/" or "?" up to the next space or closing bracket.
const ADDRESS_SPAN = /(?:https?:\/\/|www\.)[^\s)\]>"']*|(?<!\w)[/?][^\s)\]>"']*/gi;
const ISO_IN_PROSE =
  /(?<![\w/=#?&$*_.@%+~-])((?:19|20)\d{2})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?(?![\w/=#&$*_@%+~-])(?!\.\w)/g;
const AFTER_NUMBER_WORD = new RegExp(`\\b(?:${NUMBER_WORDS.join("|")})\\.?[\\s#:]*$`, "i");

// An ISO day or month standing alone as a word in what the person reads.
export function pageDatesInProse(text: string): string {
  const spans = [...text.matchAll(ADDRESS_SPAN)].map((m) => [m.index, m.index + m[0].length]);
  return text.replace(
    ISO_IN_PROSE,
    (all: string, y: string, m: string, d: string | undefined, at: number) => {
      if (spans.some(([from, to]) => at >= from && at < to)) return all;
      if (AFTER_NUMBER_WORD.test(text.slice(0, at))) return all;
      return d ? pageDate(y, m, d) : `${MONTH_ABBR[Number(m) - 1]} ${y}`;
    },
  );
}

// The numbers sent up front: `name: {json}` lines are read as JSON, the rest as prose.
export function pageDatesInLines(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const json = /^([a-z_]+: )(\{.*\}|\[.*\])$/.exec(line);
      return json ? `${json[1]}${pageDatesInJson(json[2])}` : pageDatesInProse(line);
    })
    .join("\n");
}
