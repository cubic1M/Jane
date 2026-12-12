import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CaseChecks, DecisionChecks } from "@/lib/case/invariants";
import { CaseHealth } from "./case-health";

const checks: CaseChecks = {
  waiting: 1,
  offLog: [],
  withoutWakeUp: [],
  manyWakeUps: [],
  overdueJobs: 0,
};
const words = (decisions: DecisionChecks | null) =>
  renderToStaticMarkup(<CaseHealth checks={checks} decisions={decisions} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("the decision records on /admin/health", () => {
  it("says plainly when all four things hold", () => {
    const page = text(words({ unrecorded: [], choseRuledOut: [], numberGaps: [], trimmed: [] }));
    expect(page).toContain("every choice has one record that matches it");
    expect(page).toContain("every record chose an open option");
    expect(page).toContain("every case's records run 1, 2, 3");
    expect(page).toContain("every record was kept whole");
  });

  it("says the checks couldn't be run, and still shows the rest", () => {
    const page = text(words(null));
    expect(page).toContain("Decision record checks: couldn't be run");
    expect(page).toContain("every open case has its next step set");
  });

  it("lists a case that doesn't by its id, leading to its page", () => {
    const markup = words({
      unrecorded: ["action-1"],
      choseRuledOut: [],
      numberGaps: ["action-2"],
      trimmed: ["action-3"],
    });
    expect(markup).toContain('href="/admin/actions/action-1"');
    expect(markup).toContain('href="/admin/actions/action-2"');
    expect(text(markup)).toContain("A choice without its record: 1");
    expect(text(markup)).toContain("Records missing a number: 1");
    expect(text(markup)).toContain("A record had to be trimmed: 1");
  });
});
