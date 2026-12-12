// What a charge line says about how many it is for: "12 x $25.00", "x12", "12 seats", "Qty 12". A change
// in how many is a change in what is bought, not in the price, so a line whose count differs from the
// other bill's, or shows one that can not be read, is never held against it (findings.ts).

export type Quantity = { kind: "none" } | { kind: "count"; n: number } | { kind: "unreadable" };

const UNIT =
  "(?:seats?|users?|lines?|licen[sc]es?|extensions?|devices?|phones?|numbers?|ports?|channels?|trunks?|mailboxes|units?|subscribers?)";
// A count: before a multiplication sign or "@" and a price, after one, before a unit word, or after "qty".
const COUNTS = [
  /(?<![\d.])(\d{1,6})\s*[x×@]\s*\$?\d/giu,
  /(?<![\p{L}\d])[x×]\s*(\d{1,6})(?![\d.])/giu,
  new RegExp(`(?<![\\d.$])(\\d{1,6})\\s+${UNIT}\\b`, "giu"),
  /\b(?:qty|quantity)\.?:?\s*(\d{1,6})(?![\d.])/giu,
];
// Something that says "this many" without a count that reads cleanly.
const MARKER = /\b(?:qty|quantity)\b|(?<=\d)\s*[x×@]\s*(?=\$|\d)|(?<![\p{L}\d])[x×]\s*(?=\d)/iu;

export function quantityOf(text: string): Quantity {
  const counts = new Set<number>();
  for (const pattern of COUNTS) {
    for (const match of text.matchAll(pattern)) counts.add(Number(match[1]));
  }
  if (counts.size === 1) return { kind: "count", n: [...counts][0] };
  if (counts.size > 1 || MARKER.test(text)) return { kind: "unreadable" };
  return { kind: "none" };
}

// Whether two lines are for the same number of things: neither says how many (a flat charge), or both do
// and it is the same. A count on one line only, or one that can not be read, is not the same.
export function sameQuantity(a: string, b: string): boolean {
  const [x, y] = [quantityOf(a), quantityOf(b)];
  if (x.kind === "none" && y.kind === "none") return true;
  return x.kind === "count" && y.kind === "count" && x.n === y.n;
}
