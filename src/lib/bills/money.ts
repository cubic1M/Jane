import { MAX_AMOUNT_CENTS } from "@/config/bills";

// Every dash a bill may use for a minus: hyphen-minus, the Unicode minus sign, en and em dash, and the
// hyphens a word processor makes. Built from code points so the source holds none of them.
export const DASH_CHARS = [0x2d, 0x2212, 0x2013, 0x2014, 0x2010, 0x2011]
  .map((c) => String.fromCharCode(c))
  .join("");
const DASHES = new RegExp(`[${DASH_CHARS}]`, "g");

// An amount as a bill prints it, to whole cents; null when it is not one. The reader is told to write
// a signed decimal ("-25.00"), but providers print credits as -25.00, $-25.00, (25.00), 25.00 CR or
// 25.00-, a charge as 25.00 DR, and money as $1,234.56 or $.50, with any of the dashes above. Anything
// else is null, never guessed.
const AMOUNT = /^(-)?\$?\s*(-)?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{2}))?$/;

export function parseAmountCents(raw: string): number | null {
  let text = raw.replace(DASHES, "-").trim();
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (/\s*CR$/i.test(text)) {
    text = text.replace(/\s*CR$/i, "").trim();
    negative = true;
  }
  // A debit is a charge: it is what a bill prints after an ordinary amount.
  text = text.replace(/\s*DR$/i, "").trim();
  if (text.endsWith("-")) {
    negative = true;
    text = text.slice(0, -1).trim();
  }
  const match = AMOUNT.exec(text);
  if (!match) return null;
  const [, minus, minusAfterDollar, whole, cents] = match;
  if (whole === undefined && cents === undefined) return null;
  if (minus || minusAfterDollar) negative = true;
  const total = Number((whole ?? "0").replace(/,/g, "")) * 100 + Number(cents ?? "0");
  if (!Number.isSafeInteger(total) || total > MAX_AMOUNT_CENTS) return null;
  return negative ? -total : total;
}

// "$1,234.56", "-$25.00"; for the report and for the tests.
export function dollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  return `${sign}$${whole}.${String(abs % 100).padStart(2, "0")}`;
}
