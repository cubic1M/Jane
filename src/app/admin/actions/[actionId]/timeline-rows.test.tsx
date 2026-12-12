import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { shownDecision } from "@/lib/case/decision-words";
import { goAhead } from "@/lib/case/choices";
import { TimelineRows, type Row } from "./timeline-rows";

const decision = goAhead("email", {
  ai: {
    model: "claude-opus-5-5",
    ms: 2_100,
    inputTokens: null,
    outputTokens: null,
    passed: [],
    failed: ["guardrails"],
    used: false,
  },
});

const row = (over: Partial<Row>): Row => ({
  seq: 1,
  at: new Date("2027-01-02T10:00:00Z"),
  iso: "2027-01-02T10:00:00.000Z",
  when: "Jan 2, 10:00 UTC",
  words: "Decided to write to the company",
  channel: "email",
  channelWords: "Email",
  step: 1,
  messageId: null,
  rule: {
    before: "To do, Jane is working on it",
    after: "To do, Jane is working on it",
    setOff: ["An email or call to the company"],
    reason: "Jane is to write to the company",
  },
  decision: shownDecision({ ...decision, decidedBy: decision.by }),
  noRecord: false,
  unshown: false,
  ...over,
});

const page = (rows: Row[], openAt: number | null) =>
  renderToStaticMarkup(<TimelineRows rows={rows} openAt={openAt} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the rows of a case's timeline", () => {
  it("shows only what happened until a row is opened", () => {
    const closed = text(page([row({})], null));
    expect(closed).toContain("Decided to write to the company");
    expect(closed).toContain("Step through the case");
    expect(closed).not.toContain("How should this be done?");
  });

  it("shows an open row's decision, every option and what ruled each out, and the rule", () => {
    const open = text(page([row({})], 0));
    expect(open).toContain("1 of 1");
    expect(open).toContain("How should this be done?");
    expect(open).toContain("Decided by Jane&#x27;s rules");
    expect(open).toContain("✓ Email the company");
    expect(open).toContain("Ruled out: Jane can do it itself");
    expect(open).toContain("Jane is to write to the company.");
    expect(open).toContain("An email or call to the company");
    expect(open).toContain("Its answer wasn&#x27;t used: a rule decided.");
    expect(open).toContain("its words didn&#x27;t pass the message checks");
  });

  it("says so when no record was kept, and still shows what changed", () => {
    const old = text(page([row({ decision: null, noRecord: true })], 0));
    expect(old).toContain("No record was kept of this decision.");
    expect(old).toContain("What changed");
  });

  it("says in one line that a record can't be shown, and still says what changed", () => {
    const odd = text(page([row({ decision: null, unshown: true })], 0));
    expect(odd).toContain("This record can&#x27;t be shown.");
    expect(odd).toContain("What changed");
    expect(odd).not.toContain("No record was kept");
  });

  it("shows a choice no event came of", () => {
    const only = text(page([row({ seq: null, rule: null, words: "Decided: don't send it" })], 0));
    expect(only).toContain("Nothing changed on the case.");
  });
});
