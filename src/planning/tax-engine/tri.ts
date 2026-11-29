// Three-valued logic for the rule engine (tax roadmap 1.4, step T11): Kleene's strong logic. A rule's
// condition is "yes", "no" or "unknown" (a fact it needs is not known yet). Unknown is never turned
// into yes or no by a guess: only a fact can do that, and once a condition is yes or no, learning
// another fact never changes it (the monotonicity the property test pins).

export type Tri = "yes" | "no" | "unknown";

export const triOf = (value: boolean | null | undefined): Tri =>
  value === true ? "yes" : value === false ? "no" : "unknown";

// All of them: one "no" settles it; otherwise one "unknown" leaves it open. No conditions is "yes".
export const and = (...xs: readonly Tri[]): Tri =>
  xs.includes("no") ? "no" : xs.includes("unknown") ? "unknown" : "yes";

// Any of them: one "yes" settles it; otherwise one "unknown" leaves it open. No conditions is "no".
export const or = (...xs: readonly Tri[]): Tri =>
  xs.includes("yes") ? "yes" : xs.includes("unknown") ? "unknown" : "no";

export const not = (x: Tri): Tri => (x === "yes" ? "no" : x === "no" ? "yes" : "unknown");
