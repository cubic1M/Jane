import { describe, expect, it } from "vitest";
import type { GateOneConfig } from "@/config/gate-one";
import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";
import type { GateOneCounts } from "./gate-one";
import {
  APPROVED_BELOW_TARGET,
  countingWords,
  countWords,
  definitions,
  GATE_ONE_INVALID,
  GATE_ONE_UNSET,
  numberNames,
  passWords,
  sideLines,
  targetWords,
} from "./gate-one-words";

// The Gate 1 block's words (spec step 299): the founders' sentence word for word, definitions
// built from the config's numbers, and plain operational words only.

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

const allWords = (config: GateOneConfig) =>
  [
    ...Object.values(numberNames(config)),
    ...Object.values(targetWords(config)),
    ...definitions(config).flatMap((d) => [d.name, d.words]),
  ].join("\n");

describe("the Gate 1 block's words", () => {
  it("say #2 is below its target in the founders' exact sentence", () => {
    expect(APPROVED_BELOW_TARGET).toBe(
      "Approved a move is below its target: fix the product before signing a partner (founders, 2026-12-18)",
    );
  });

  it("say no numbers show until the days are set, naming the config file", () => {
    expect(GATE_ONE_UNSET).toBe(
      "Gate 1 shows no numbers until the founders set its start day and its gate day in src/config/gate-one.ts.",
    );
    expect(GATE_ONE_INVALID).toContain("src/config/gate-one.ts");
  });

  it("build the definitions and targets from the config's numbers", () => {
    const words = allWords(AS_WRITTEN);
    for (const part of [
      "100 or more",
      "40% or more",
      "30% or more",
      "20% or more",
      "5% or more",
      "25% or more",
      "at least 14 days past their first link",
      "on days 23 to 30",
      "#3 Active in days 23–30",
      "Plaid's 10 trial links",
      "at least 3 of the other 5",
    ]) {
      expect(words, part).toContain(part);
    }
    const changed: GateOneConfig = {
      ...AS_WRITTEN,
      linkedTarget: 150,
      shareTargets: { approved: 45, active: 35, waitlist: 15, members: 7, ownAi: 33 },
      approveWithinDays: 10,
      activeFromDay: 20,
      activeToDay: 27,
      othersNeeded: 2,
      ownAiCountsTowardThree: false,
      canPassWithLinkedMissed: false,
    };
    const after = allWords(changed);
    for (const part of [
      "150 or more",
      "45% or more",
      "35% or more",
      "15% or more",
      "7% or more",
      "33% or more",
      "at least 10 days past their first link",
      "within those 10 days",
      "on days 20 to 27",
      "#3 Active in days 20–27",
      "at least 2 of the other 4 are (#6 doesn't count toward them), and #1 is met",
    ]) {
      expect(after, part).toContain(part);
    }
    for (const gone of ["100 or more", "40% or more", "14 days", "23 to 30", "23–30"]) {
      expect(after, gone).not.toContain(gone);
    }
  });

  it("say whether practice sweep yeses and AI-proposal approvals count, as the config says", () => {
    const view = { counts: COUNTS };
    expect(sideLines(view, AS_WRITTEN)[1]).toBe(
      "#2, of the 8 at least 14 days past their first link: did it themselves (not counted): 1; practice sweep yeses (counted): 1; approvals of AI proposals (not counted): 1.",
    );
    const flipped = {
      ...AS_WRITTEN,
      practiceSweepYesesCount: false,
      aiProposalApprovalsCount: true,
    };
    expect(sideLines(view, flipped)[1]).toBe(
      "#2, of the 8 at least 14 days past their first link: did it themselves (not counted): 1; practice sweep yeses (not counted): 1; approvals of AI proposals (counted): 1.",
    );
    expect(definitions(flipped)[1].words).toContain(
      "Practice sweep yeses are not counted; approvals of AI proposals are counted.",
    );
  });

  it("show Plaid links and uploads apart, with the bank connections used beside the total", () => {
    const view = { counts: COUNTS, slots: { used: 10, limit: 10 } };
    expect(countWords(view).linked).toBe(
      "9 (8 through Plaid, 1 by statement upload only; 10 of 10 bank connections used)",
    );
    expect(sideLines(view, AS_WRITTEN)[0]).toBe(
      "#1: 2 uploaded a statement since the start day. Plaid's 10 trial links were used on 2009-02-01, so uploads count from then.",
    );
    const before = { ...COUNTS, linked: { ...COUNTS.linked, tenthPlaidLinkAt: null } };
    expect(countWords({ counts: before, slots: { used: 7, limit: 10 } }).linked).toBe(
      "9 (8 through Plaid, 1 by statement upload only; 7 of 10 bank connections used)",
    );
    expect(sideLines({ counts: before }, AS_WRITTEN)[0]).toBe(
      "#1: 2 uploaded a statement since the start day. Uploads count once Plaid's 10 trial links are used.",
    );
    // #3's line is out of the people #3 counts; where #4's joined is beside its count, not here.
    expect(sideLines(view, AS_WRITTEN).slice(2)).toEqual([
      "#3, of the 8 at least 30 days past their first link: active only through a digest click: 2.",
    ]);
  });

  it("give each count as n of N with its share rounded down, and #6 with who was asked and when", () => {
    const slots = { used: 10, limit: 10 };
    expect(countWords({ counts: COUNTS, slots })).toEqual({
      linked: "9 (8 through Plaid, 1 by statement upload only; 10 of 10 bank connections used)",
      approved: "3 of 8 (37%)",
      active: "4 of 8 (50%)",
      waitlist:
        "4 of 9 (44%): 1 from the idle-cash card, 1 from the plan item, 1 from the box on /report, 1 with no place recorded",
      members: "1 of 9 (11%)",
      ownAi: "4 of 12 asked (33%), asked on 2009-03-01",
    });
    const empty = countWords({
      counts: {
        ...COUNTS,
        approved: { ...COUNTS.approved, cohort: 0, approved: 0 },
        ownAi: null,
      },
      slots,
    });
    expect(empty.approved).toBe("0 of 0 (nobody to count yet)");
    expect(empty.ownAi).toBe("No entry yet");
  });

  it('answer "as of today" before the gate day and give the verdict on it', () => {
    const met = {
      linked: false,
      approved: false,
      active: true,
      waitlist: true,
      members: true,
      ownAi: true,
    };
    const pass = {
      passes: false,
      others: ["linked", "active", "waitlist", "members", "ownAi"] as const,
      othersMet: 4,
    };
    const view = { gateDay: "2009-03-31", met, pass: { ...pass, others: [...pass.others] } };
    expect(passWords({ ...view, final: false }, AS_WRITTEN)).toBe(
      "As of today: Gate 1 doesn't pass. #2 isn't met, and 4 of the other 5 are met; it needs #2 and 3 of them.",
    );
    expect(
      passWords(
        {
          ...view,
          final: true,
          met: { ...met, approved: true },
          pass: { ...view.pass, passes: true },
        },
        AS_WRITTEN,
      ),
    ).toBe(
      "The verdict on 2009-03-31: Gate 1 passes. #2 is met, and 4 of the other 5 are met; it needs #2 and 3 of them.",
    );
    expect(
      passWords({ ...view, final: false }, { ...AS_WRITTEN, canPassWithLinkedMissed: false }),
    ).toContain("it needs #2, #1 and 3 of them.");
    const days = { startDay: "2009-01-05", gateDay: "2009-03-31" };
    expect(countingWords({ ...days, final: false, started: true })).toBe(
      "Counting from 2009-01-05 through 2009-03-30, with the verdict on the gate day, 2009-03-31.",
    );
    expect(countingWords({ ...days, final: true, started: true })).toBe(
      "Counting from 2009-01-05 through 2009-03-30. The gate day, 2009-03-31, has come: this is the verdict.",
    );
    expect(countingWords({ ...days, final: false, started: false })).toBe(
      "Counting from 2009-01-05 through 2009-03-30. Counting starts on 2009-01-05.",
    );
  });

  it("say #2 counts a yes in the mode the account is in, and when #6's verdict is fixed", () => {
    const [, approved, , , , , rule] = definitions(AS_WRITTEN);
    expect(approved.words).toContain(
      "said yes to a move Jane makes, in the mode their account is in, within those 14 days",
    );
    // The other numbers count through the day before the gate day; #6 takes the gate day's own
    // entries too, and then no more.
    expect(rule.words).toContain(
      "counting runs from the start day through the day before the gate day, and the gate day gives the verdict. #6 is the exception: the verdict takes the latest entry asked on or before the gate day and saved by the end of it, so an entry saved after the gate day doesn't change the verdict.",
    );
  });

  // An admin page: plain operational words, nothing a lawyer should see.
  it("hold no legal, consent or privacy wording", () => {
    const words = [
      allWords(AS_WRITTEN),
      APPROVED_BELOW_TARGET,
      GATE_ONE_UNSET,
      GATE_ONE_INVALID,
      ...Object.values(countWords({ counts: COUNTS, slots: { used: 1, limit: 10 } })),
      ...sideLines({ counts: COUNTS }, AS_WRITTEN),
    ].join("\n");
    expect(words).not.toMatch(/consent|privacy|legal|lawyer|counsel|terms of|authoriz/i);
  });
});
