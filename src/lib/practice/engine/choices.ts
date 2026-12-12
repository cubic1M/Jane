import type { Decision, Option } from "@/lib/case/decisions";
import type { Verdict } from "../jane/decide";
import type { Verified } from "../world/verify";

// The records a practice negotiation writes, built from what the rules decided. They describe the
// choice just made; they make none.

// What Jane did about a vendor's reply: all five ways, each with the rule that ruled it out.
export function offerChoice(verdict: Verdict): Decision {
  return {
    point: "offer",
    options: verdict.options,
    chosen: verdict.next,
    why: verdict.why,
    by: "code",
    facts: verdict.facts,
    ai: null,
  };
}

// Next month's bill, set against what was agreed.
export function billChoice(verified: Verified): Decision {
  const options: Option[] = [
    { code: "proven", open: verified.result === "proven", blockedBy: verified.why },
    {
      code: "not_applied",
      open: verified.result === "not_applied",
      blockedBy: verified.result === "proven" ? "price_shown" : null,
    },
  ];
  return {
    point: "bill_check",
    options,
    chosen: verified.result,
    why: [verified.why ?? "price_shown"],
    by: "code",
    facts: {
      oldCents: verified.oldCents,
      newCents: verified.newCents,
      agreedCents: verified.agreedCents,
    },
    ai: null,
  };
}
