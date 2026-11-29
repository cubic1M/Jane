import type { Fact, Profile } from "@/profile/build";
import { appliesTo } from "@/profile/facts";

// What Jane knows about a person and what it can't tell yet, as "What Jane knows about you" lists
// them. With no months of data Jane has watched nothing: only what the person told it is known
// (debugger 11-13, a new student: "Your household: just you · My guess · 15% sure" and "You have a
// 401(k): no · I saw this · 81% sure", both "in 0 months of data"). A fact is listed as not known yet
// only to a person it can apply to (src/profile/facts.ts appliesWhen), so a single person is not
// asked whether their spouse itemizes (walk fault 3).
export function splitFacts(profile: Pick<Profile, "facts" | "months">): {
  known: Fact[];
  unknown: Fact[];
} {
  const facts = Object.values(profile.facts);
  const isKnown = (f: Fact) => f.value !== null && (profile.months > 0 || f.source === "told");
  return {
    known: facts.filter(isKnown),
    unknown: facts.filter((f) => !isKnown(f) && appliesTo(f.key, profile.facts)),
  };
}
