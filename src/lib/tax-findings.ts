import { TAX_FINDING_RENOTIFY, TAX_FINDINGS_LOCK } from "@/config/tax-facts";
import { NoTaxParamsError } from "@/config/tax-params";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import { withPersonLock } from "@/lib/person-lock";
import { loadTaxHousehold } from "@/lib/tax-facts/load";
import { isTrialUser } from "@/lib/trial-ids";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import type { EvaluateOptions } from "@/planning/tax-engine/evaluate";
import type { TaxHousehold } from "@/planning/tax-engine/facts";
import { evaluateOnce, figuresFor } from "@/planning/tax-engine/findings";
import type { RuleResult, TaxRule } from "@/planning/tax-engine/rule";

// The store for what the rule engine finds (tax roadmap 1.8, step T12): one row of tax_findings per
// person, tax year and rule, updated in place by every scan, so the Taxes page (T25) and the chat can
// read the verdicts without running the rules, and so a change of verdict can be noticed.
//
//  - The row's fingerprint covers only the facts the rule reads and the year's parameters, so a new
//    transaction that no rule reads changes nothing.
//  - A verdict of "no" is stored too ("checked, doesn't fit this year"); it survives every rescan.
//  - What the person was last shown (shown_outcome, shown_high_cents) is only moved when a card for
//    the finding is out and the finding changed in a way worth saying again: the outcome moved, or
//    the high end rose by TAX_FINDING_RENOTIFY (20% and $100). The card's text is rewritten by every
//    scan anyway (same card id, no new card); this decides the audit line and the analytics event.
//  - The audit log gets tax_finding_changed when an outcome moves (rule, year, from, to: no figure);
//    analytics gets tax_finding_shown with the rule id only, never an amount (section 7216 and data
//    minimisation, tax roadmap 1.8).
//  - A trial person leaves nothing here. Forget deletes every row (src/lib/tax-facts/through.ts),
//    since the trace holds the told facts the verdict read.
// A failure here is logged and never stops the scan.

type Options = {
  client?: PrismaClient;
  now?: Date;
  rules?: readonly TaxRule[];
  figures?: EvaluateOptions;
  // What the scan priced the credit rules on, by year (ProfileInput.taxFigures): used when `figures`
  // is not given.
  taxFigures?: Readonly<Record<number, EvaluateOptions>>;
  // Reads a year's household again, just before its verdicts are written (the person's own record,
  // by default). Tests give their own.
  reload?: (taxYear: number) => Promise<TaxHousehold>;
};

export const taxFindingCardId = (rule: Pick<TaxRule, "topic">, year: number): string | null =>
  rule.topic ? `taxes:${rule.topic}:${year}` : null;

// A finding already shown is said again only for a change of outcome or a real rise.
export function worthSayingAgain(
  shown: { outcome: string | null; highCents: number | null },
  now: { outcome: string; highCents: number },
): boolean {
  if (shown.outcome === null || shown.highCents === null) return true;
  if (shown.outcome !== now.outcome) return true;
  const rise = now.highCents - shown.highCents;
  return (
    rise >= TAX_FINDING_RENOTIFY.riseCents &&
    rise * 100 >= shown.highCents * TAX_FINDING_RENOTIFY.risePercent
  );
}

// Everything but the person-and-rule key, as the row keeps it.
function rowOf(result: RuleResult, now: Date) {
  const amount = result.amount;
  return {
    ruleVersion: result.ruleVersion,
    paramsVersion: result.paramsVersion,
    fingerprint: result.fingerprint,
    outcome: result.outcome,
    claimant: result.claimant,
    amountLowCents: amount?.lowCents ?? 0,
    amountHighCents: amount?.highCents ?? 0,
    missing: result.missing.map((m) => `${m.member}/${m.key}`),
    // JSON through a round trip: only plain data goes in.
    trace: JSON.parse(
      JSON.stringify({
        figure: amount?.figure ?? null,
        read: result.read,
        failed: result.failed,
      }),
    ) as Prisma.InputJsonValue,
    lastEvaluatedAt: now,
  };
}

// Whether two runs of the rules gave the same verdicts on the same facts (rule, fingerprint, outcome).
function sameVerdicts(a: readonly RuleResult[], b: readonly RuleResult[]): boolean {
  const key = (r: RuleResult) => `${r.ruleId}|${r.fingerprint}|${r.outcome}`;
  return a.length === b.length && a.every((r, i) => key(r) === key(b[i]));
}

// Stores the verdicts of every rule for each year's household. `shown` holds the ids of the cards
// the scan has just produced (taxes:<topic>:<year>).
export async function recordTaxFindings(
  userId: string,
  households: Readonly<Record<number, TaxHousehold>> | undefined,
  shown: ReadonlySet<string>,
  {
    client = defaultClient,
    now = new Date(),
    rules = TAX_RULES,
    figures,
    taxFigures,
    reload,
  }: Options = {},
): Promise<void> {
  if (isTrialUser(userId) || !households || rules.length === 0) return;
  const db = scopedFor(userId, client);
  for (const h of Object.values(households)) {
    try {
      // Not worked out when the figures a rule reads are not there: never priced on $0.
      const priced = figures ?? figuresFor(h, rules, taxFigures);
      if (!priced) continue;
      let results: RuleResult[];
      try {
        results = evaluateOnce(h, rules, priced);
      } catch (error) {
        // A year Jane has no IRS figures for has no findings.
        if (error instanceof NoTaxParamsError) continue;
        throw error;
      }
      // The re-read and the write are one step under the person's lock, which Forget takes too when
      // it deletes the findings (src/lib/tax-facts/through.ts): a Forget can no longer land between
      // the re-read and the write and be overtaken by verdicts that hold the forgotten fact.
      const verdicts = results;
      await withPersonLock(
        TAX_FINDINGS_LOCK,
        userId,
        async () => {
          // The scan read the household some time ago. If the record has moved since (an answer was taken
          // back, a fact was added), these verdicts are stale and are not written: they could hold a fact
          // the person has just forgotten. The scan that follows the change writes the right ones.
          const load =
            reload ?? ((year: number) => loadTaxHousehold(userId, year, { client, now }));
          const fresh = evaluateOnce(await load(h.taxYear), rules, priced);
          if (!sameVerdicts(verdicts, fresh)) return;
          const stored = await db.taxFindings.findMany({ where: { taxYear: h.taxYear } });
          const before = new Map(stored.map((row) => [row.ruleId, row]));
          for (const result of verdicts) {
            const rule = rules.find((r) => r.id === result.ruleId);
            const prev = before.get(result.ruleId);
            const data = rowOf(result, now);
            const cardId = rule ? taxFindingCardId(rule, h.taxYear) : null;
            const out = cardId !== null && shown.has(cardId);
            const again =
              out &&
              worthSayingAgain(
                { outcome: prev?.shownOutcome ?? null, highCents: prev?.shownHighCents ?? null },
                { outcome: data.outcome, highCents: data.amountHighCents },
              );
            const shownNow = again
              ? {
                  shownOutcome: data.outcome,
                  shownHighCents: data.amountHighCents,
                  shownFingerprint: data.fingerprint,
                  shownAt: now,
                }
              : {};
            // The audit line first: a line for a write that then fails is a harmless extra (the next scan
            // writes it again), a write with no line is not.
            if (prev ? prev.outcome !== data.outcome : data.outcome !== "no") {
              await logAudit(
                SYSTEM_ACTOR,
                "tax_finding_changed",
                { type: "user", id: userId },
                {
                  ruleId: result.ruleId,
                  taxYear: h.taxYear,
                  from: prev?.outcome ?? "none",
                  to: data.outcome,
                },
              );
            }
            if (prev) {
              await db.taxFindings.update({
                where: { id: prev.id },
                data: { ...data, ...shownNow },
              });
            } else {
              try {
                await db.taxFindings.create({
                  data: { userId, taxYear: h.taxYear, ruleId: result.ruleId, ...data, ...shownNow },
                });
              } catch (error) {
                // Another scan of the same person stored it a moment ago: update that row instead.
                if ((error as { code?: string }).code !== "P2002") throw error;
                await db.taxFindings.updateMany({
                  where: { taxYear: h.taxYear, ruleId: result.ruleId },
                  data: { ...data, ...shownNow },
                });
              }
            }
            if (again) await track(userId, "tax_finding_shown", { rule_id: result.ruleId });
          }
        },
        { client, wait: true },
      );
    } catch (error) {
      log.error("tax findings: could not be recorded", {
        year: h.taxYear,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }
}
