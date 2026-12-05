import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CaseChecks } from "@/lib/case/invariants";
import { CaseHealth } from "./case-health";

const checks: CaseChecks = {
  waiting: 2,
  offLog: [],
  withoutWakeUp: [],
  manyWakeUps: [],
  overdueJobs: 0,
};

const html = (over: Partial<CaseChecks> = {}) =>
  renderToStaticMarkup(<CaseHealth checks={{ ...checks, ...over }} />);
const words = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("the agent's cases on /admin/health", () => {
  it("says plainly when both things hold", () => {
    const text = words(html());
    expect(text).toContain("2 open cases");
    expect(text).toContain("every open case has its next step set");
    expect(text).toContain("every log replays to its action");
    expect(text).toContain("Overdue jobs: none");
  });

  it("lists a case nothing will wake by its id, leading to its page", () => {
    const markup = html({ withoutWakeUp: ["action-1"], overdueJobs: 3 });
    expect(markup).toContain('href="/admin/actions/action-1"');
    expect(words(markup)).toContain("Nothing will wake it: 1");
    expect(words(markup)).toContain("3 more than 60 minutes past due");
  });
});
