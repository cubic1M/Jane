import { describe, expect, it } from "vitest";
import { federalParams, isAwaited, SUPPORTED_TAX_YEARS } from "@/config/tax-params";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import { TOY_STUDENT_RULE } from "@/planning/tax-engine/toy-rules";
import { FIGURE_IDS } from "./figures";
import { probePlan } from "./probes";
import { loadRuleCases, ruleCaseProblems, ruleCoverageGaps, sourceHostOk } from "./rule-cases";
import { ESTIMATOR_YEARS, loadCases } from "./serialize";
import type { RuleCase } from "./types";

// "No figure ships without a case" (Tax T2).

describe("every year the parameters cover", () => {
  it.each(SUPPORTED_TAX_YEARS)("%i has bench cases", (year) => {
    expect(
      loadCases(year).length,
      `add bench cases for ${year} (src/tax-bench/cases/${year})`,
    ).toBeGreaterThan(0);
  });
});

describe.each(ESTIMATOR_YEARS)("every figure of the estimate has a case, %i", (year) => {
  const cases = loadCases(year);

  it.each(FIGURE_IDS)("%s", (id) => {
    const using = cases.filter((c) => id in c.expected).map((c) => c.id);
    expect(using, `no ${year} bench case checks ${id}: add one`).not.toEqual([]);
  });

  it("is not satisfied only by cases that are expected to fail", () => {
    for (const id of FIGURE_IDS) {
      const passing = cases.filter(
        (c) => id in c.expected && !c.expectedFailure?.figures.includes(id),
      );
      expect(passing.length, `${id} is checked only by expected failures`).toBeGreaterThan(0);
    }
  });
});

// The same rule for the parameters: every group of the year's figures has boundary probes, or says
// why not and which step brings it into the estimate.
const STEP = /^(T([3-9]|[12]\d|3[0-4])|none)$/;
const isRateOrShare = (path: string) => /(Rate|rate|Share|share)(\[\d+\])?$/.test(path);

function leaves(value: unknown, path: string, out: [string, number][] = []): [string, number][] {
  if (typeof value === "number") out.push([path, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => leaves(v, `${path}[${i}]`, out));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) leaves(v, path ? `${path}.${k}` : k, out);
  return out;
}

describe.each(ESTIMATOR_YEARS)("every figure of the %i parameters has a boundary probe", (year) => {
  const plan = probePlan(year);
  const all = Object.entries(federalParams(year)).filter(
    ([, g]) => typeof g === "object" && g !== null && "status" in g,
  ) as [string, { status: string; value: unknown }][];
  // An awaited group (T32b) holds no value to probe: it must be exempt, with its step.
  const awaitedKeys = all.filter(([, g]) => isAwaited(g)).map(([k]) => k);
  const groups = all.filter(([, g]) => !isAwaited(g)).map(([key, g]) => [key, g.value] as const);

  it("plans exactly the groups the year has", () => {
    expect(Object.keys(plan).sort()).toEqual(all.map(([k]) => k).sort());
  });

  it("exempts every awaited group, saying why", () => {
    for (const key of awaitedKeys) {
      const entry = plan[key];
      expect("exempt" in entry, `${key} is awaited: no probes`).toBe(true);
    }
    expect([...awaitedKeys].sort()).toEqual(year === 2027 ? ["mileage", "withholding"] : []);
  });

  it.each(groups)("%s", (key, value) => {
    const entry = plan[key];
    if ("exempt" in entry) {
      expect(entry.exempt.length, `${key}: say why`).toBeGreaterThan(20);
      expect(entry.step, key).toMatch(STEP);
      return;
    }
    expect(entry.probes.length, key).toBeGreaterThan(0);
    // Every amount in the group that is not a rate is either probed or named as an amount.
    const probed = new Set(entry.probes.map((p) => p.param));
    const loose = leaves(value, "")
      .filter(([path, n]) => n !== 0 && !isRateOrShare(path) && !probed.has(path))
      .filter(([path]) => !entry.amounts?.some((re) => re.test(path)))
      .map(([path]) => path);
    expect(
      loose,
      `${key}: figures with no probe (add one, or list it as an amount with a reason)`,
    ).toEqual([]);
  });
});

// The same rule for the engine's rules (T11): no rule ships without a bench case for each year it
// applies to, and every case runs and says what it expects.
describe("every rule of the catalogue has a case for each year it applies to", () => {
  const cases = SUPPORTED_TAX_YEARS.flatMap((y) => loadRuleCases(y));

  it("has no gaps", () => {
    expect(ruleCoverageGaps(TAX_RULES, cases)).toEqual([]);
  });

  it.each(cases.map((c) => [c.id, c] as const))("%s runs and agrees", (_id, c) => {
    expect(ruleCaseProblems(c).problems).toEqual([]);
    expect(sourceHostOk(c.source.url), `${c.id}: ${c.source.url}`).toBe(true);
    expect(c.source.where.length, c.id).toBeGreaterThan(10);
    if (c.source.kind === "hand")
      expect(c.note?.length ?? 0, `${c.id} needs its arithmetic`).toBeGreaterThan(20);
  });

  it("has distinct case ids", () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });
});

describe("the coverage rule itself, on toy rules", () => {
  const caseFor = (ruleId: string, taxYear: number, over: Partial<RuleCase> = {}): RuleCase => ({
    id: `${ruleId}-${taxYear}`,
    title: "a toy case",
    ruleId,
    taxYear,
    source: {
      kind: "hand",
      url: "https://www.irs.gov/publications/p501",
      where: "a toy case, not tax law",
    },
    facts: [
      { key: "residency.status", value: "citizen_or_green_card" },
      { key: "person.half_time", value: true },
      { key: "filing.status", value: "single" },
    ],
    expected: { outcome: "yes", lowCents: 80_500, highCents: 161_000, missing: [] },
    note: "A tenth of the single standard deduction, $16,100 in 2026: $1,610.",
    ...over,
  });

  it("fails for a toy rule without a case", () => {
    expect(ruleCoverageGaps([TOY_STUDENT_RULE], [])).toEqual([
      "rule toy.student has no bench case for 2025",
      "rule toy.student has no bench case for 2026",
    ]);
  });

  it("fails for a toy rule with a case for one year only", () => {
    expect(ruleCoverageGaps([TOY_STUDENT_RULE], [caseFor("toy.student", 2026)])).toEqual([
      "rule toy.student has no bench case for 2025",
    ]);
  });

  it("passes with a case for each year", () => {
    const cases = [
      caseFor("toy.student", 2025, { expected: { outcome: "yes" } }),
      caseFor("toy.student", 2026),
    ];
    expect(ruleCoverageGaps([TOY_STUDENT_RULE], cases)).toEqual([]);
    for (const c of cases) expect(ruleCaseProblems(c, [TOY_STUDENT_RULE]).problems).toEqual([]);
  });

  it("fails a case for a rule that does not exist or does not apply that year", () => {
    const cases = [
      caseFor("toy.student", 2025),
      caseFor("toy.student", 2026),
      caseFor("toy.student", 2027),
      caseFor("toy.nothing", 2026),
    ];
    expect(ruleCoverageGaps([TOY_STUDENT_RULE], cases)).toEqual([
      "case toy.student-2027: rule toy.student does not apply to 2027",
      "case toy.nothing-2026: no rule toy.nothing",
    ]);
  });

  it("fails a case whose answer is wrong, and one for a rule that did not run", () => {
    const wrong = caseFor("toy.student", 2026, {
      expected: { outcome: "no", failed: "half_time" },
    });
    expect(ruleCaseProblems(wrong, [TOY_STUDENT_RULE]).problems).toEqual([
      'toy.student-2026: outcome is "yes", expected "no"',
      'toy.student-2026: failed condition is undefined, expected "half_time"',
    ]);
    expect(ruleCaseProblems(caseFor("toy.student", 2027), [TOY_STUDENT_RULE]).problems).toEqual([
      "toy.student-2027: rule toy.student did not run",
    ]);
  });

  it("a case file's source must be an IRS or law page", () => {
    expect(sourceHostOk("https://www.irs.gov/publications/p501")).toBe(true);
    expect(sourceHostOk("http://www.irs.gov/publications/p501")).toBe(false);
    expect(sourceHostOk("https://example.com/p501")).toBe(false);
  });
});
