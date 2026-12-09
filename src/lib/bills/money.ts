import { MAX_AMOUNT_CENTS } from "@/config/bills";

// An amount as a bill prints it, to whole cents; null when it is not one. The reader is told to write
// a signed decimal ("-25.00"), but providers print credits as -25.00, (25.00), 25.00 CR or 25.00-,
// and money as $1,234.56, $.50 or --. Anything else is null, never guessed.
const AMOUNT = /^(-)?\$?\s*(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{2}))?$/;

export function parseAmountCents(raw: string): number | null {
  let text = raw.trim();
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (/\s*CR$/i.test(text)) {
    text = text.replace(/\s*CR$/i, "").trim();
    negative = true;
  }
  if (text.endsWith("-")) {
    negative = true;
    text = text.slice(0, -1).trim();
  }
  const match = AMOUNT.exec(text);
  if (!match) return null;
  const [, minus, whole, cents] = match;
  if (whole === undefined && cents === undefined) return null;
  if (minus) negative = true;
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
