import { ROW_TOLERANCE_OF_FONT, type QuoteLevel } from "@/config/bills";
import type { PageText, PdfText, TextPiece } from "./pdf-text";
import { squash } from "./text";

// Was this really on the bill? The reader copies each line's text, and a PDF's text layer rarely
// keeps a line whole: the label and its amount come out as separate runs, columns in an order that
// isn't the page's reading order. So a line is found two ways:
//   row:  its label and its amount are on the same row of the page, by where they sit;
//   page: its label and its amount are both on the page (or on the page and its neighbour, for a
//         line that breaks across a page), wherever they sit.
// Not found at either is false evidence, and the line can't be used. Pure: no file, no clock.

type Row = { text: string; pieces: TextPiece[] };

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

// The page's text in the file's own order, and in reading order (top to bottom, left to right).
const layerText = (page: PageText) => page.pieces.map((p) => p.str).join(" ");
const readingText = (rows: Row[]) => rows.map((r) => r.text).join(" ");

// "12.50" or "1,250.50" as a pattern that doesn't match inside a longer number.
function amountPattern(cents: number): RegExp {
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100));
  const dd = String(abs % 100).padStart(2, "0");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const head = grouped === whole ? whole : `(?:${grouped}|${whole})`;
  // "$.50" is printed without a leading zero.
  const lead = whole === "0" ? "(?:0)?" : head;
  return new RegExp(`(?<![\\d.,])${lead}\\.${dd}(?!\\d)`);
}

export type QuoteTarget = {
  page: number;
  // What identifies the line: its label (or, for a sentence, the sentence).
  label: string;
  // The amount in cents, when the line has one.
  cents: number | null;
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

// A label whose first words end one page and whose last words begin the next: the first part is among
// the last rows of the one, the rest among the first rows of the other.
function breaksAcross(label: string, before: Row[], after: Row[]): boolean {
  if (label.length < MIN_BROKEN_LABEL) return false;
  const tail = squash(
    before
      .slice(-EDGE_ROWS)
      .map((r) => r.text)
      .join(" "),
  );
  const head = squash(
    after
      .slice(0, EDGE_ROWS)
      .map((r) => r.text)
      .join(" "),
  );
  for (let k = label.length - MIN_HALF; k >= MIN_HALF; k--) {
    if (tail.includes(label.slice(0, k)) && head.includes(label.slice(k))) return true;
  }
  return false;
}

export function checkQuote(pdf: PdfText | null, target: QuoteTarget): QuoteResult {
  if (pdf?.kind !== "text") return "unchecked";
  const label = squash(target.label);
  const here = pdf.pages.find((p) => p.page === target.page);
  if (!label || !here) return "missing";
  const rows = rowsOf(here);
  const amount = target.cents === null ? null : amountPattern(target.cents);

  // Row: one row of the page holds both.
  const sameRow = rows.some(
    (row) => squash(row.text).includes(label) && (amount === null || amount.test(row.text)),
  );
  if (sameRow) return "row";

  // Page: the label and the amount are both on the page, in either order of its text, or the label
  // breaks across the page's edge into its neighbour (the amount is then on this page or that one).
  const texts = [layerText(here), readingText(rows)];
  const next = pdf.pages.find((p) => p.page === target.page + 1);
  const before = pdf.pages.find((p) => p.page === target.page - 1);
  const across =
    (next !== undefined && breaksAcross(label, rows, rowsOf(next))) ||
    (before !== undefined && breaksAcross(label, rowsOf(before), rows));
  const hasLabel = across || texts.some((t) => squash(t).includes(label));
  const amountTexts = across
    ? [...texts, ...[next, before].filter((n) => n).map((n) => layerText(n!))]
    : texts;
  const hasAmount = amount === null || amountTexts.some((t) => amount.test(t));
  return hasLabel && hasAmount ? "page" : "missing";
}
