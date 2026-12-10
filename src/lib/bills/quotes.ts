import { MIN_LABEL_CHARS, ROW_TOLERANCE_OF_FONT, type QuoteLevel } from "@/config/bills";
import { DASH_CHARS } from "./money";
import type { PageText, PdfText, TextPiece } from "./pdf-text";
import { charCount, tokens } from "./text";

// Was this really on the bill? The reader copies each line's text, and a PDF's text layer rarely
// keeps a line whole: the label and its amount come out as separate runs, columns in an order that
// isn't the page's reading order. So a line is found two ways:
//   row:  its label, as whole words, and its amount are on the same row of the page, by where they sit;
//   page: the label is on the page but its amount is on another row (a stacked layout), or the label
//         wraps onto the next row, or breaks across the page's edge.
// A row is held to what it says: the amount is the LAST amount on the row (a row with a quantity, a unit
// price and a total verifies only the total) and its sign is the sign the bill prints (a credit is -25.00,
// (25.00), 25.00 CR or 25.00-; a charge has none). Not found at either is false evidence, and the line
// can't be used. Words are matched as words, never as substrings ("fee" is not in "coffee", "Line 1-2"
// is not "Line 12"), and a label of fewer than MIN_LABEL_CHARS letters and digits verifies nothing.
// Pure: no file, no clock.

type Row = { text: string; pieces: TextPiece[] };
type Money = { cents: number; negative: boolean };

const rowsOf = (page: PageText): Row[] => {
  const pieces = [...page.pieces].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; font: number; pieces: TextPiece[] }[] = [];
  for (const piece of pieces) {
    const row = rows.find((r) => Math.abs(r.y - piece.y) <= ROW_TOLERANCE_OF_FONT * r.font);
    if (row) row.pieces.push(piece);
    else rows.push({ y: piece.y, font: piece.fontSize, pieces: [piece] });
  }
  return rows.map((r) => {
    const sorted = r.pieces.sort((a, b) => a.x - b.x);
    return { text: sorted.map((p) => p.str).join(" "), pieces: sorted };
  });
};

const NUMBER = /(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d*)\.(\d{2})(?!\d)/g;
const NEGATIVE_BEFORE = new RegExp(`(?:[${DASH_CHARS}]\\$?|\\$[${DASH_CHARS}]|\\(\\$?)$`);
const NEGATIVE_AFTER = new RegExp(`^(?:\\s?CR\\b|[${DASH_CHARS}])`, "i");

// Every amount in a text, in order, with its sign as the bill prints it. A minus counts only when it
// touches the amount: a dash with a space on both sides is a separator ("Late fee - $9.99").
export function moneyIn(text: string): Money[] {
  const found: Money[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const at = m.index ?? 0;
    const before = text.slice(Math.max(0, at - 4), at);
    const after = text.slice(at + m[0].length, at + m[0].length + 4);
    const whole = Number((m[1] || "0").replace(/,/g, ""));
    const opened = /\(\$?$/.test(before);
    const closed = /^\)/.test(after);
    found.push({
      cents: whole * 100 + Number(m[2]),
      negative: NEGATIVE_BEFORE.test(before) || NEGATIVE_AFTER.test(after) || (opened && closed),
    });
  }
  return found;
}

// An amount with its words taken off, for the words of a line that has no label of its own.
const withoutMoney = (text: string) => text.replace(NUMBER, " ");

// The words of a row as the file has them, and again with a word broken by a hyphen at the end of a run
// joined up ("recov-" then "ery").
function streams(row: Row): string[][] {
  const plain = tokens(row.text);
  const joined: string[] = [];
  for (const piece of row.pieces) {
    const last = joined.length - 1;
    if (last >= 0 && /[\p{L}]-$/u.test(joined[last]) && /^\p{L}/u.test(piece.str)) {
      joined[last] = joined[last].slice(0, -1) + piece.str;
    } else joined.push(piece.str);
  }
  return [plain, tokens(joined.join(" "))];
}

// Whether the words appear in a row, side by side and in order.
function contains(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((word, k) => haystack[i + k] === word)) return true;
  }
  return false;
}
const rowHas = (row: Row, words: string[]) => streams(row).some((s) => contains(s, words));
// Words that run from the end of one row onto the next: found across the two, and not in either alone.
const spans = (row: Row, next: Row, words: string[]) =>
  contains([...streams(row)[0], ...streams(next)[0]], words) &&
  !rowHas(row, words) &&
  !rowHas(next, words);

export type QuoteTarget = {
  page: number;
  // What identifies the line: its label (or, for a sentence, the sentence).
  label: string;
  // The amount in cents, when the line has one.
  cents: number | null;
  // The whole line as copied: its words stand in for a label too short to find.
  quote?: string;
};

// "unchecked": the file has no text layer to check against (a scan, a picture, or a PDF that would
// not open). "missing": it has one, and the line is not in it.
export type QuoteResult = QuoteLevel | "missing" | "unchecked";

// How many rows at the foot of a page and the head of the next may hold the two halves of a line that
// breaks across the page (the head of a page is a header and a title before its first row).
const EDGE_ROWS = 6;
const MIN_HALF = 4;
// A shorter label is not a line that breaks: it would match almost anything.
const MIN_BROKEN_LABEL = 12;

// The words to look for: the label's, or the whole line's when the label is too short to tell anything
// apart. Null when there is nothing to find it by.
function wordsFor(target: QuoteTarget): string[] | null {
  if (charCount(target.label) >= MIN_LABEL_CHARS) return tokens(target.label);
  const quote = withoutMoney(target.quote ?? "");
  return charCount(quote) >= MIN_LABEL_CHARS ? tokens(quote) : null;
}

const isAmount = (row: Row, cents: number): boolean => {
  const last = moneyIn(row.text).at(-1);
  return last !== undefined && last.cents === Math.abs(cents) && last.negative === cents < 0;
};

// A label that breaks across the edge of a page: its first words end one page and its last words begin
// the next.
function breaksAcross(words: string[], before: Row[], after: Row[]): boolean {
  if (words.join("").length < MIN_BROKEN_LABEL) return false;
  const tail = before.slice(-EDGE_ROWS).flatMap((r) => streams(r)[0]);
  const head = after.slice(0, EDGE_ROWS).flatMap((r) => streams(r)[0]);
  for (let k = 1; k < words.length; k++) {
    const [first, rest] = [words.slice(0, k), words.slice(k)];
    if (first.join("").length < MIN_HALF || rest.join("").length < MIN_HALF) continue;
    if (contains(tail, first) && contains(head, rest)) return true;
  }
  return false;
}

export function checkQuote(pdf: PdfText | null, target: QuoteTarget): QuoteResult {
  if (pdf?.kind !== "text") return "unchecked";
  const words = wordsFor(target);
  const here = pdf.pages.find((p) => p.page === target.page);
  if (!words || !here) return "missing";
  const rows = rowsOf(here);
  const cents = target.cents;

  // Row: one row of the page holds the label and, as its last amount, the amount.
  if (rows.some((row) => rowHas(row, words) && (cents === null || isAmount(row, cents)))) {
    return "row";
  }
  if (cents === null) {
    // A sentence that wraps onto the next row, or breaks across a page.
    const wrapped = rows.some((row, i) => {
      const next = rows[i + 1];
      return next !== undefined && spans(row, next, words);
    });
    if (wrapped) return "page";
  } else {
    const amountOnPage = rows.some((row) => isAmount(row, cents));
    // Stacked: the label on a row with no amount of its own, the amount on a row of its own.
    const stacked = rows.some((row) => rowHas(row, words) && moneyIn(row.text).length === 0);
    if (stacked && amountOnPage) return "page";
    // Wrapped: the label runs onto a second row, and the amount ends one of the two.
    const wrapped = rows.some((row, i) => {
      const next = rows[i + 1];
      if (next === undefined) return false;
      if (!spans(row, next, words)) return false;
      return isAmount(row, cents) || isAmount(next, cents);
    });
    if (wrapped) return "page";
  }
  // Across a page's edge: the amount is on this page or the neighbour.
  const next = pdf.pages.find((p) => p.page === target.page + 1);
  const before = pdf.pages.find((p) => p.page === target.page - 1);
  for (const [first, second] of [
    [rows, next ? rowsOf(next) : null],
    [before ? rowsOf(before) : null, rows],
  ] as const) {
    if (!first || !second || !breaksAcross(words, first, second)) continue;
    if (cents === null) return "page";
    if ([...first, ...second].some((row) => isAmount(row, cents))) return "page";
  }
  return "missing";
}

// How many rows of the page print this line whole (its words and, as the last amount, its amount): how
// many times the line is in the file. A reader that copies one printed line twice is caught by this.
export function printedRows(pdf: PdfText | null, target: QuoteTarget): number | null {
  if (pdf?.kind !== "text") return null;
  const words = wordsFor(target);
  const here = pdf.pages.find((p) => p.page === target.page);
  if (!words || !here || target.cents === null) return 0;
  const cents = target.cents;
  return rowsOf(here).filter((row) => rowHas(row, words) && isAmount(row, cents)).length;
}

// Whether an amount is printed anywhere in the file's text, with the sign it is given (the bill's stated
// total is found this way: a total the reader invented is not in the file).
export function amountInFile(pdf: PdfText | null, cents: number): boolean | null {
  if (pdf?.kind !== "text") return null;
  return pdf.pages.some((page) =>
    rowsOf(page).some((row) =>
      moneyIn(row.text).some((m) => m.cents === Math.abs(cents) && m.negative === cents < 0),
    ),
  );
}
