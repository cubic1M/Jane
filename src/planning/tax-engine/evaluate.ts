import { federalParams, PARAMS_VERSION, type FederalParams } from "@/config/tax-params";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import { fact, type TaxFact, type TaxHousehold } from "@/planning/tax-engine/facts";
import {
  expandNeeds,
  fingerprintOf,
  slotId,
  type FactSlot,
} from "@/planning/tax-engine/fingerprint";
import { GATE_FAILED, GATE_NEEDS, residencyGate } from "@/planning/tax-engine/gate";
import type {
  AmountResult,
  Missing,
  Need,
  RuleContext,
  RuleResult,
  TaxRule,
} from "@/planning/tax-engine/rule";
import { factRef, type Figure } from "@/planning/tax-engine/trace";
import type { Tri } from "@/planning/tax-engine/tri";

// The rule engine (tax roadmap 1.4 and 1.8, step T11): runs every rule that applies to the
// household's tax year and gives one verdict per rule. Pure and deterministic: the household record,
// the year's cited parameters and the three figures from a first estimator pass are all it reads (no
// clock, no database), and the same record twice gives the same verdicts, byte for byte.
//
//  1. A year Jane has no figures for throws NoTaxParamsError, the way the estimator does.
//  2. A rule that is for residents only meets the residency gate first (gate.ts): a likely
//     nonresident is "no" with the Publication 519 reason; unknown is "unknown", and the rule's
//     other conditions still run, so a "no" among them still settles it.
//  3. Conditions run in their listed order; the first "no" settles the rule and nothing after it is
//     asked. A missing fact is never an error: the condition says "unknown" and the fact is listed
//     in `missing`.
//  4. When the outcome is not "no", the amount is priced; if it is only "unknown" the low end is $0.

export type EvaluateOptions = Readonly<{
  magiCents: Figure;
  earnedCents: Figure;
  taxBeforeCreditsCents: Figure;
  // What the estimate itself counts for each rule credit (rule id to cents), when the figures come
  // from an estimate (src/lib/tax-rule-figures.ts). The rules never read it: the cards do, so a
  // card's worth is the estimate's own number, never the rule's maximum. Absent: the rule's amount.
  creditWorthCents?: Readonly<Record<string, number>>;
}>;

// A copy of the facts that remembers which were asked for, to catch a rule reading a fact it did
// not declare.
// Asking whether a fact is there (`has`) is a read too, and so is walking all of them.
class SpyFacts extends Map<string, TaxFact<unknown>> {
  readonly reads = new Set<string>();
  override get(id: string) {
    this.reads.add(id);
    return super.get(id);
  }
  override has(id: string) {
    this.reads.add(id);
    return super.has(id);
  }
  private readAll() {
    for (const id of super.keys()) this.reads.add(id);
  }
  override entries() {
    this.readAll();
    return super.entries();
  }
  override values() {
    this.readAll();
    return super.values();
  }
  override [Symbol.iterator]() {
    this.readAll();
    return super[Symbol.iterator]();
  }
  override forEach(...args: Parameters<Map<string, TaxFact<unknown>>["forEach"]>) {
    this.readAll();
    super.forEach(...args);
  }
}

const unique = (missing: Missing[]): Missing[] => {
  const seen = new Set<string>();
  return missing.filter((m) => {
    const id = `${m.member}/${m.key}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const unknownSlots = (h: TaxHousehold, slots: readonly FactSlot[]): Missing[] =>
  slots
    .filter((s) => fact(h, s.key, s.member).status === "unknown")
    .map((s) => ({ key: s.key, member: s.member }));

function evaluateRule(
  h: TaxHousehold,
  p: FederalParams,
  rule: TaxRule,
  x: RuleContext,
  paramsVersion: string,
): RuleResult {
  const gateNeeds: readonly Need[] = rule.residentOnly ? GATE_NEEDS : [];
  const allNeeds: Need[] = [
    ...gateNeeds,
    ...rule.conditions.flatMap((c) => c.needs),
    ...rule.amountNeeds,
  ];
  const slots = expandNeeds(h, allNeeds);
  const declared = new Set(slots.map(slotId));
  const spy = new SpyFacts(h.facts);
  const view: TaxHousehold = { ...h, facts: spy };

  let failed: RuleResult["failed"] = null;
  const missing: Missing[] = [];
  let unknown = false;

  if (rule.residentOnly) {
    // Through the spy, so the facts the gate actually reads are the ones reported.
    const gate = residencyGate(view);
    if (gate.kind === "likely_nonresident") failed = GATE_FAILED;
    else if (gate.kind === "unknown") {
      unknown = true;
      missing.push(...gate.missing);
    }
  }
  if (!failed)
    for (const c of rule.conditions) {
      const t: Tri = c.test(view, p, x);
      if (t === "no") {
        failed = { conditionId: c.id, text: c.text, source: c.source };
        break;
      }
      if (t === "unknown") {
        unknown = true;
        missing.push(...unknownSlots(h, expandNeeds(h, c.needs)));
      }
    }

  const outcome: Tri = failed ? "no" : unknown ? "unknown" : "yes";
  let amount: AmountResult | null = null;
  if (outcome !== "no") {
    const priced = rule.amount(view, p, x);
    // Not knowing whether it applies means it might be nothing.
    amount = outcome === "unknown" ? { ...priced, lowCents: 0 } : priced;
    missing.push(...unknownSlots(h, expandNeeds(h, rule.amountNeeds)));
  }

  // What the verdict used: the facts the gate, the conditions and the amount actually asked for (a
  // condition after the one that said no is never run). Not every declared fact.
  const read = [...spy.reads]
    .sort()
    .map((id) => h.facts.get(id))
    .filter((f): f is TaxFact<unknown> => f !== undefined);
  return {
    ruleId: rule.id,
    ruleVersion: rule.version,
    taxYear: h.taxYear,
    kind: rule.kind,
    claimant: amount?.claimant ?? "self",
    outcome,
    failed,
    missing: failed ? [] : unique(missing),
    read: read.map(factRef),
    amount,
    fingerprint: fingerprintOf({
      ruleId: rule.id,
      version: rule.version,
      taxYear: h.taxYear,
      paramsVersion,
      household: h,
      needs: allNeeds,
    }),
    paramsVersion,
    minConfidence: read.length ? Math.min(...read.map((f) => f.confidence)) : 100,
    undeclared: [...spy.reads].filter((id) => !declared.has(id)).sort(),
  };
}

export function evaluateHousehold(
  h: TaxHousehold,
  opts: EvaluateOptions,
  rules: readonly TaxRule[] = TAX_RULES,
): RuleResult[] {
  // Refuses a year with no figures (NoTaxParamsError) before anything else.
  const p = federalParams(h.taxYear);
  const paramsVersion = PARAMS_VERSION[String(h.taxYear)] ?? "";
  const x: RuleContext = { taxYear: h.taxYear, today: h.today, ...opts };
  return rules
    .filter((r) => r.years.includes(h.taxYear))
    .slice()
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
    .map((r) => evaluateRule(h, p, r, x, paramsVersion));
}
