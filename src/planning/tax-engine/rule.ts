import type { SuggestionTopic } from "@/config/people";
import type { TaxFactKey } from "@/config/tax-facts";
import type { FederalParams } from "@/config/tax-params";
import type { TaxHousehold } from "@/planning/tax-engine/facts";
import type { Tri } from "@/planning/tax-engine/tri";
import type { FactRef, Figure } from "@/planning/tax-engine/trace";

// The shape of a tax rule (tax roadmap 1.4, step T11). A rule is data plus two pure functions: a
// list of conditions (each answers yes, no or unknown from the household's facts) and an amount.
// Nothing in a rule reads the clock, the database or the network: the household record and the
// year's cited parameters are all it gets, so the same record always gives the same verdict.
//
// How a rule says which facts it reads: every condition lists its `needs`, and the rule lists the
// `amountNeeds` its amount reads. A fact read that is not listed is reported on the result
// (`undeclared`) and the bench fails on it, so a fingerprint never misses a fact that matters.

// "each_member" stands for every member of the household still in it (optionally only those whose
// relationship is `relationship`), one fact each; any other value is one member key ("self",
// "child:c_...").
export type Need = Readonly<{
  key: TaxFactKey;
  member?: string;
  relationship?: string;
  // The values the fact can take, when finite: the next-question score (T22) tries each.
  domain?: readonly unknown[];
}>;

export const EACH_MEMBER = "each_member";

// What a rule's amount can use besides the facts: the figures of a first estimator pass without
// credits (T13 supplies them; T11's evaluate takes them as given).
export type RuleContext = Readonly<{
  taxYear: number;
  // The person's own day, from the household record (never the clock).
  today: string;
  magiCents: Figure;
  earnedCents: Figure;
  taxBeforeCreditsCents: Figure;
}>;

export type Condition = Readonly<{
  id: string;
  // A neutral sentence for the case where this condition is the one that says no.
  text: string;
  // Where the condition comes from (a publication, a section of the Code).
  source: string;
  test: (h: TaxHousehold, p: FederalParams, x: RuleContext) => Tri;
  needs: readonly Need[];
}>;

// "claiming_person": it goes on someone else's return (a parent's), never into the person's own.
export type Claimant = "self" | "spouse" | "joint" | "claiming_person";

export type RuleKind =
  | "credit_nonrefundable"
  | "credit_refundable"
  | "credit_split"
  | "adjustment"
  | "below_line_deduction"
  | "itemized"
  | "exclusion"
  | "state_credit"
  | "fact";

export type AmountResult = Readonly<{
  figure: Figure;
  // The range, in cents. For a rule whose outcome is unknown the engine sets `lowCents` to 0.
  lowCents: number;
  highCents: number;
  // When the credit is split, the high end's two parts.
  refundableCents?: number;
  nonrefundableCents?: number;
  claimant: Claimant;
  // Plain data the rule's own re-pricer uses to price the same credit at another income (src/
  // planning/tax-engine/credits.ts repriceCredit): a what-if that changes income asks the estimate
  // again, and an income-sensitive credit is priced again with it. Absent: the amount is final.
  repricing?: Readonly<Record<string, string | number | boolean>>;
}>;

export type TaxRule = Readonly<{
  id: string;
  // What the rule is called in a sentence, lower case and with its article: "the American
  // opportunity credit". The findings' wording (wording.ts) puts it into every text the person
  // reads, so it names the credit and nothing else.
  name: string;
  version: number;
  jurisdiction: "US" | "CA";
  // The tax years the rule applies to; every one must be a year Jane has figures for.
  years: readonly number[];
  kind: RuleKind;
  // Not open to a nonresident alien (Pub. 519): the residency gate runs first.
  residentOnly: boolean;
  // The suggestion topic its card is filed under (the card's id is taxes:<topic>:<year>), or null for
  // a rule that gets no card of its own. Two rules never share a topic for one year.
  topic: SuggestionTopic | null;
  // Position in CREDIT_ORDER (form-line order); ties broken by id.
  order: number;
  // A condition the rule does not ask about and takes as met (the felony drug conviction on the
  // American opportunity credit, D5): said on the card as "Jane assumes ...", so it is a listed
  // condition and never a hidden one.
  assumes?: string;
  // True when this household's verdict reads the first pass's figures (AGI, earned income, tax before
  // credits), so the scan must price it on the estimate's own and never on $0 stand-ins: a household
  // with no tuition has no education credit to price. Absent: the rule never reads them.
  relevant?: (h: TaxHousehold) => boolean;
  // All must be yes; one no settles it. In the listed order: cheapest and most decisive first.
  conditions: readonly Condition[];
  // The facts `amount` reads.
  amountNeeds: readonly Need[];
  amount: (h: TaxHousehold, p: FederalParams, x: RuleContext) => AmountResult;
  // Rule ids that the same expenses or person cannot also support.
  excludes?: readonly string[];
  citation: Readonly<{ title: string; url: string }>;
}>;

// A fact the verdict is waiting for: one Jane has no value for, or a residency answer of "not sure",
// which is asked again.
export type Missing = Readonly<{ key: TaxFactKey; member: string }>;

export type RuleResult = Readonly<{
  ruleId: string;
  ruleVersion: number;
  taxYear: number;
  kind: RuleKind;
  claimant: Claimant;
  // yes: every condition is met by facts Jane knows or inferred (never shown as "qualifies").
  // no: one condition fails. unknown: none fails and some fact is not known yet.
  outcome: Tri;
  // The condition that said no (the first one), when the outcome is no.
  failed: Readonly<{ conditionId: string; text: string; source: string }> | null;
  // The facts still needed, in the order the rule asks for them; empty when the outcome is no.
  missing: readonly Missing[];
  // The facts the verdict read that Jane knows, with where each came from.
  read: readonly FactRef[];
  // null when the outcome is no.
  amount: AmountResult | null;
  fingerprint: string;
  paramsVersion: string;
  // The lowest confidence (whole percent) among the known facts read; 100 when none was read.
  minConfidence: number;
  // Facts a condition or the amount read that the rule did not declare. Empty for a sound rule.
  undeclared: readonly string[];
}>;
