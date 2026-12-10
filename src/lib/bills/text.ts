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

// The words of a text, for finding a label on a page: lower case, runs of letters and digits, nothing
// else. "Line 1-2" is ["line", "1", "2"] and "Line 12" is ["line", "12"], so they stay different; a
// word is never found inside another ("fee" is not in "coffee"). Matching a label is matching a run of
// these words, never a substring.
export function tokens(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

// How many letters and digits a text holds: what a label has to tell it apart.
export const charCount = (text: string): number => tokens(text).join("").length;
