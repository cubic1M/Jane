import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveOwnAiAnswers: vi.fn() }));

import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";
import { gateOneMet, gateOnePasses, type GateOneCounts } from "@/lib/gate-one";
import type { GateOneView } from "@/lib/gate-one-sql";
import { APPROVED_BELOW_TARGET, GATE_ONE_UNSET } from "@/lib/gate-one-words";
import { GateOneBlock } from "./gate-one-block";

// The Gate 1 block on /admin/metrics (spec step 299): no numbers until both days are set; then each
// number with n of N, its target and whether it's met, the pass rule's answer, and #2's sentence
// first when it isn't met. The #6 form is there either way.

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

const COUNTS: GateOneCounts = {
  linked: {
    people: 9,
    plaid: 8,
    uploadOnly: 1,
    uploaders: 2,
    tenthPlaidLinkAt: new Date("2009-02-01T12:00:00Z"),
  },
  approved: { cohort: 8, approved: 3, yes: 2, didItThemselves: 1, practice: 1, aiProposals: 1 },
  active: { cohort: 8, active: 4, clickOnly: 2 },
  waitlist: { linked: 9, joined: 4, from: { card: 1, plan: 1, report: 1, unknown: 1 } },
  members: { linked: 9, paid: 1 },
  ownAi: { asked: 12, saidYes: 4, askedOn: "2009-03-01" },
};

function view(counts: GateOneCounts, final: boolean): GateOneView {
  const met = gateOneMet(counts, AS_WRITTEN);
  return {
    kind: "set",
    startDay: "2009-01-05",
    gateDay: "2009-03-31",
    asOf: new Date("2009-03-20T12:00:00Z"),
    final,
    started: true,
    counts,
    met,
    pass: gateOnePasses(met, AS_WRITTEN),
    slots: { used: 10, limit: 10 },
  };
}

// The founders' open choices as written, not as the shipped config has them today.
const render = (v: GateOneView) =>
  text(renderToStaticMarkup(<GateOneBlock view={v} config={AS_WRITTEN} />));

describe("the Gate 1 block", () => {
  it("shows no numbers until the founders set both days, and says so naming the config file", () => {
    const html = renderToStaticMarkup(
      <GateOneBlock view={{ kind: "unset" }} config={AS_WRITTEN} />,
    );
    const words = text(html);
    expect(words).toContain(GATE_ONE_UNSET);
    expect(html).not.toContain("<table");
    expect(words).not.toContain(APPROVED_BELOW_TARGET);
    expect(words).not.toMatch(/As of today|verdict on|\d+ of \d+ \(/);
    // The #6 form is there either way.
    for (const label of ["People asked", "Said yes", "Date asked"]) expect(words).toContain(label);
    expect(render({ kind: "invalid" })).toContain(
      "the start day and the gate day in src/config/gate-one.ts must be real days",
    );
  });

  it("says #2 is below its target first, before the numbers, when it isn't met", () => {
    const words = render(view(COUNTS, false));
    const first = words.indexOf(APPROVED_BELOW_TARGET);
    expect(first).toBeGreaterThan(words.indexOf("Gate 1"));
    for (const later of ["Counting from", "#1 Linked users", "As of today"]) {
      expect(words.indexOf(later), later).toBeGreaterThan(first);
    }
  });

  it("shows each number with n of N, its target and whether it's met, then the pass rule's answer", () => {
    const words = render(view(COUNTS, false));
    for (const row of [
      "#1 Linked users 9 (8 through Plaid, 1 by statement upload only; 10 of 10 bank connections used) 100 or more No",
      "#2 Approved a move 3 of 8 (37%) 40% or more No",
      "#3 Active in days 23–30 4 of 8 (50%) 30% or more Yes",
      "#4 Jane Cash waitlist 4 of 9 (44%): 1 from the idle-cash card, 1 from the plan item, 1 from the box on /report, 1 with no place recorded 20% or more Yes",
      "#5 Founding members 1 of 9 (11%) 5% or more Yes",
      "#6 Their own AI 4 of 12 asked (33%), asked on 2009-03-01 25% or more Yes",
    ]) {
      expect(words, row).toContain(row);
    }
    expect(words).toContain(
      "As of today: Gate 1 doesn't pass. #2 isn't met, and 4 of the other 5 are met; it needs #2 and 3 of them.",
    );
    expect(words).toContain("did it themselves (not counted): 1");
    expect(words).toContain("active only through a digest click: 2");
    expect(words).toContain("What each number counts");
  });

  it("gives the verdict on the gate day, and no #2 sentence when #2 is met", () => {
    const counts = { ...COUNTS, approved: { ...COUNTS.approved, approved: 4 } };
    const words = render(view(counts, true));
    expect(words).not.toContain(APPROVED_BELOW_TARGET);
    expect(words).toContain(
      "The verdict on 2009-03-31: Gate 1 passes. #2 is met, and 4 of the other 5 are met; it needs #2 and 3 of them.",
    );
  });
});
