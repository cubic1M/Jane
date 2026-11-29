import { fact, membersOf } from "@/planning/tax-engine/facts";
import { EACH_MEMBER, type TaxRule } from "@/planning/tax-engine/rule";
import { figureOf, paramRef } from "@/planning/tax-engine/trace";
import { triOf, type Tri } from "@/planning/tax-engine/tri";

// Two toy rules, only for the engine's tests and the bench's coverage test: they show how a rule is
// written (conditions with their needs, an amount from the year's cited figures) and give the
// tests something to evaluate. They are never in TAX_RULES, and they are not tax law.

const HTTPS = "https://www.irs.gov/publications/p501";

// Order 20: for residents only; needs the person to study at least half time and not file as
// married separate. The amount is a tenth of the single standard deduction, half of it at the low end.
export const TOY_STUDENT_RULE: TaxRule = {
  id: "toy.student",
  name: "the toy student credit",
  version: 1,
  jurisdiction: "US",
  years: [2025, 2026],
  kind: "credit_nonrefundable",
  residentOnly: true,
  topic: null,
  order: 20,
  conditions: [
    {
      id: "half_time",
      text: "A toy rule needs the person to study at least half time.",
      source: HTTPS,
      needs: [{ key: "person.half_time" }],
      test: (h): Tri => triOf(fact<boolean>(h, "person.half_time").value),
    },
    {
      id: "not_married_separate",
      text: "A toy rule is not open to a person who files as married filing separately.",
      source: HTTPS,
      needs: [{ key: "filing.status" }],
      test: (h): Tri => {
        const status = fact<string>(h, "filing.status").value;
        return status === null ? "unknown" : triOf(status !== "married_separate");
      },
    },
  ],
  amountNeeds: [],
  amount: (_h, p) => {
    const single = p.standardDeduction.value.single;
    const high = Math.round(single / 10);
    return {
      figure: figureOf("credit.toy_student", high, "10% x single standard deduction", {
        params: [paramRef("standardDeduction.single", p.year, single, p.standardDeduction)],
        ruleIds: ["toy.student"],
      }),
      lowCents: Math.round(high / 2),
      highCents: high,
      claimant: "self",
    };
  },
  citation: { title: "A toy rule (not tax law)", url: HTTPS },
};

// Order 10: open to everyone; needs a child who lived with the person at least six months. The
// amount is the year's child tax credit per child, for each such child. Reads each child member's
// months, so it shows the "each_member" need.
export const TOY_CHILD_RULE: TaxRule = {
  id: "toy.child",
  name: "the toy child credit",
  version: 3,
  jurisdiction: "US",
  years: [2025, 2026, 2027],
  kind: "credit_split",
  residentOnly: false,
  topic: null,
  order: 10,
  conditions: [
    {
      id: "child_six_months",
      text: "A toy rule needs a child who lived with the person more than half the year.",
      source: HTTPS,
      needs: [{ key: "member.months_lived_with_you", member: EACH_MEMBER, relationship: "child" }],
      test: (h): Tri => {
        const months = membersOf(h, "child").map(
          (m) => fact<number>(h, "member.months_lived_with_you", m.key).value,
        );
        if (months.some((n) => typeof n === "number" && n >= 6)) return "yes";
        return months.length > 0 && months.every((n) => typeof n === "number") ? "no" : "unknown";
      },
    },
  ],
  amountNeeds: [
    { key: "member.months_lived_with_you", member: EACH_MEMBER, relationship: "child" },
  ],
  amount: (h, p) => {
    const months = membersOf(h, "child").map(
      (m) => fact<number>(h, "member.months_lived_with_you", m.key).value,
    );
    // Sure of these; the ones with no answer yet may count too, at the high end.
    const sure = months.filter((n) => typeof n === "number" && n >= 6).length;
    const maybe = sure + months.filter((n) => n === null).length;
    const per = p.ctc.value.perChild;
    const refundablePer = Math.min(per, p.ctc.value.refundablePerChild);
    return {
      figure: figureOf("credit.toy_child", per * maybe, `${maybe} x child tax credit per child`, {
        params: [paramRef("ctc.perChild", p.year, per, p.ctc)],
        ruleIds: ["toy.child"],
      }),
      lowCents: per * sure,
      highCents: per * maybe,
      // The split is of the high end.
      refundableCents: refundablePer * maybe,
      nonrefundableCents: (per - refundablePer) * maybe,
      claimant: "self",
    };
  },
  citation: { title: "A toy rule (not tax law)", url: HTTPS },
};

export const TOY_RULES: readonly TaxRule[] = [TOY_STUDENT_RULE, TOY_CHILD_RULE];
