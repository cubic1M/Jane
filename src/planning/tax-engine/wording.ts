import { DEMO_ADVICE_LABEL } from "@/config/advice";
import { TAX_FINDING_CONFIDENCE_CAP, taxFactSpec, type TaxFactKey } from "@/config/tax-facts";
import { HEADLINE_MAX, HEADLINE_MAX_WORDS, SHORT_MAX } from "@/detectors/contract";
import { formatWholeDollars } from "@/lib/money";
import type { Missing, RuleResult, TaxRule } from "@/planning/tax-engine/rule";

// What a rule's verdict says to a person (tax roadmap 1.12, step T12): one template for each
// verdict, for a real account and for demo advice. Pure text from the verdict, the rule's name and
// its citation; nothing here decides whether a card is shown (src/detectors/tax-rules.ts does).
//
//  - W-H "may fit" (verdict yes, real): a hedged figure with its source; never "you qualify",
//    "claim", "file", "elect", "switch"; "an estimate, not a tax return".
//  - W-N "can't tell yet" (verdict unknown): names the facts it is waiting for; no figure.
//  - W-A demo advice (adviceMode only): the same facts with a recommendation, labelled
//    DEMO_ADVICE_LABEL.
//  - A verdict of no has no text here: the person is shown nothing for it.
// Jane is "it". Every template is run through tellsThemToAct and the banned list in wording.test.ts.

export type FindingMode = "real" | "demo";

export type FindingText = Readonly<{
  title: string;
  headline: string;
  short: string;
  why: string;
}>;

// "about $2,420" or "about $1,000 to $2,420".
export function rangeText(lowCents: number, highCents: number): string {
  const low = Math.min(lowCents, highCents);
  const lowText = formatWholeDollars(low);
  const highText = formatWholeDollars(highCents);
  return lowText === highText || low <= 0 ? `about ${highText}` : `about ${lowText} to ${highText}`;
}

// "a; b; c": the facts a verdict is waiting for, each as the person would see it asked.
const listOf = (items: readonly string[]): string => items.join("; ");

const capFirst = (s: string) => (s.length > 0 ? s[0].toUpperCase() + s.slice(1) : s);

// A label that would put a banned word in a card ("claim") is said another way here.
const PHRASE: Readonly<Partial<Record<TaxFactKey, string>>> = {
  "filing.claimed_as_dependent": "Whether someone else lists you as a dependent",
  "filing.status": "Your filing status",
  "person.aotc_years_claimed": "Years you have taken the American opportunity credit",
  "member.files_joint": "Whether they sign a joint return",
};

// What a fact is called to the person: the label of its key ("Your status for US tax"), once for a
// fact asked of each member of the household.
export function missingLabels(missing: readonly Missing[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of missing) {
    const label = PHRASE[m.key] ?? taxFactSpec(m.key).label;
    if (!seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

// The first of the candidates that fits a card's headline (HEADLINE_MAX characters, HEADLINE_MAX_WORDS
// words), else the last one, which always does.
function fitting(candidates: readonly string[]): string {
  const ok = candidates.find(
    (c) => c.length <= HEADLINE_MAX && c.split(/\s+/).length <= HEADLINE_MAX_WORDS,
  );
  return ok ?? candidates[candidates.length - 1];
}

const clipTo = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:\s]+$/, "")}…`;
};

const FOOTER = "It is an estimate from your accounts and answers, not a tax return.";

// The facts the verdict used are not listed here (the page's "Why?" shows them, with where each came
// from): the text names the rule, the year, the range, the source and what is still missing.
export function findingText(
  rule: Pick<TaxRule, "name" | "citation" | "assumes">,
  result: Pick<RuleResult, "outcome" | "taxYear" | "missing" | "amount">,
  mode: FindingMode,
): FindingText | null {
  const { name, citation } = rule;
  const year = result.taxYear;
  if (result.outcome === "no" || !result.amount) return null;
  const { lowCents, highCents } = result.amount;
  const waiting = missingLabels(result.missing);
  const source = `(${citation.title})`;
  const demoLabel = mode === "demo" ? ` ${DEMO_ADVICE_LABEL}.` : "";

  if (result.outcome === "unknown") {
    // W-N: names what is missing, no figure.
    const needs = waiting.length > 0 ? listOf(waiting) : "one more answer";
    // A dependent's credit goes on the return of whoever lists them, so the unknown card says that
    // return, not "your" own (the estimate never counts it for the student).
    const theirs = result.amount.claimant === "claiming_person";
    const whose = theirs ? "the return of whoever lists you as a dependent" : "your return";
    return {
      title: theirs
        ? `Jane can't tell yet whether ${name} fits ${whose} for ${year}`
        : `Jane can't tell yet whether ${name} fits your ${year} return`,
      headline: fitting([
        `Note ${name} needs one more answer`,
        `Note ${name} needs answers`,
        "Note a tax credit needs an answer",
      ]),
      short: clipTo(`Jane can't tell yet. Still needed: ${needs}.`, SHORT_MAX),
      why:
        `Jane can't tell yet whether ${name} fits ${theirs ? `${whose} for ${year}` : `your ${year} return`}. Still needed: ${needs}. ` +
        `Once it knows, it checks ${name} ${source}. ${FOOTER}${demoLabel}`,
    };
  }

  // The verdict is yes: every condition holds on what Jane knows.
  const range = rangeText(lowCents, highCents);
  const more = waiting.length > 0 ? ` Still needed for the exact figure: ${listOf(waiting)}.` : "";
  // A condition the rule takes as met and does not ask about (the felony drug conviction): said.
  const assumed = rule.assumes ? ` Jane assumes ${rule.assumes}.` : "";
  if (result.amount.claimant === "claiming_person") {
    // A credit that goes on someone else's return (a dependent student's): said so, with their range,
    // and not counted in this person's own estimate. Real accounts get a hedged fact; demo advice the
    // same labelled.
    return {
      title: `${capFirst(name)} may go on the return of whoever lists you as a dependent`,
      headline: fitting([`Note ${name} may go on their return`, "Note a tax credit may be theirs"]),
      short: clipTo(
        `If someone lists you as a dependent, ${name} for ${year} goes on their return: ${range} there.`,
        SHORT_MAX,
      ),
      why:
        `If someone else lists you as a dependent, ${name} for ${year} goes on their return, not ` +
        `yours: it could be ${range} there ${source}. Jane does not count it in your own estimate.` +
        `${more}${assumed} ${FOOTER}${demoLabel}`,
    };
  }
  if (mode === "demo") {
    // W-A: a recommendation, labelled.
    return {
      title: `Check ${name} on your ${year} return: it could be ${range}`,
      headline: fitting([
        `Check ${name}, get ${formatWholeDollars(highCents)} back`,
        `Check ${name}`,
        "Check a tax credit",
      ]),
      short: clipTo(`Your answers fit ${name} for ${year}: ${range}.`, SHORT_MAX),
      why:
        `For ${year}, what you've told Jane and what it sees fit the conditions it checks for ${name}. ` +
        `Worth checking on your return: it could be ${range} ${source}.${more}${assumed} ${FOOTER}${demoLabel}`,
    };
  }
  // W-H: a hedged figure; the headline names none.
  return {
    title: `${capFirst(name)} may fit your ${year} return`,
    headline: fitting([
      `Note ${name} may fit you`,
      `Note ${name} may fit`,
      "Note a tax credit may fit you",
    ]),
    short: clipTo(`Your accounts and answers may fit ${name} for ${year}: ${range}.`, SHORT_MAX),
    why:
      `For ${year}, what you've told Jane and what it sees fit the conditions it checks for ${name}. ` +
      `If they hold on your return, it could be ${range} ${source}.${more}${assumed} ${FOOTER}`,
  };
}

// How sure the card says it is: the least sure fact the verdict read, capped (a verdict is an
// estimate, and one still waiting for a fact is less), and why in a few words.
export function findingConfidence(
  result: Pick<RuleResult, "outcome" | "minConfidence" | "read" | "missing">,
): { percent: number; reason: string } {
  const unknown = result.outcome === "unknown";
  const cap = unknown ? TAX_FINDING_CONFIDENCE_CAP.unknown : TAX_FINDING_CONFIDENCE_CAP.yes;
  const percent = Math.max(1, Math.min(result.minConfidence, cap));
  const facts = result.read.length;
  const reason = unknown
    ? `it still needs ${result.missing.length} fact${result.missing.length === 1 ? "" : "s"}, so this is a maybe`
    : facts === 0
      ? "an estimate from the IRS's rules; no fact of yours was needed"
      : `an estimate from ${facts} fact${facts === 1 ? "" : "s"} of yours; the least sure is ${result.minConfidence}%`;
  return { percent, reason };
}
