import { oneLine } from "@/lib/untrusted-text";

// Text copied off a bill is written by another company: it is shown only as quoted evidence, one line,
// never longer than the limit, and never as markup (React escapes it; this also drops control and
// invisible characters so a line cannot look like another section of anything).
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export function cleanText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return oneLine(value.replace(INVISIBLE, " ")).slice(0, limit).trim();
}

// For matching a quote against the PDF's own text: lower case, curly quotes and dashes made plain,
// and only letters and digits kept, so spacing, punctuation and a hyphen at a line break don't
// matter. Two different texts can squash alike; that is the point (it only has to find the
// words), and the amount is checked separately and exactly.
export function squash(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Cf}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}
