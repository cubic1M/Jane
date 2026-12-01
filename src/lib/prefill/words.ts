import { dayLabel } from "@/lib/day-label";
import type { Sheet, Source } from "@/lib/prefill/types";

// How a sheet speaks (design note E): the count line with its split, and the chip that says where a
// value came from. Plain statements of fact; nothing here tells a person to do anything.

// "Jane filled 4 of 5: 2 you told it, 2 from your bank." Only values the person told or their bank
// showed are counted: an account's name or a guess is shown and labelled, never counted. Null when
// there is nothing to count.
export function countLine(counts: Sheet["counts"]): string | null {
  if (counts.total === 0) return null;
  const parts = [
    ...(counts.told > 0 ? [`${counts.told} you told it`] : []),
    ...(counts.bank > 0 ? [`${counts.bank} from your bank`] : []),
  ];
  return `Jane filled ${counts.filled} of ${counts.total}${parts.length > 0 ? `: ${parts.join(", ")}` : ""}.`;
}

// The values taken from the person's account (their sign-in name or email), which are not counted.
export function accountLine(accountUsed: readonly string[]): string | null {
  const n = accountUsed.length;
  return n === 0
    ? null
    : `${n} more ${n === 1 ? "uses" : "use"} your account: check ${n === 1 ? "it" : "them"}.`;
}

// The chip beside a value. Text, not colour alone.
export function chipOf(source: Source | null, asOf: string | null, today: string): string | null {
  const day = asOf ? dayLabel(asOf, { year: asOf.slice(0, 4) !== today.slice(0, 4) }) : null;
  switch (source) {
    case "told":
      return day ? `Your answer, ${day}` : "Your answer";
    case "bank":
      return "Your bank";
    case "reference":
      return "From Jane's list";
    case "account":
      return "From your account: check it";
    case "guess":
      return "A guess: check it";
    default:
      return null;
  }
}
