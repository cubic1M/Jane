import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveOwnAiAnswers: vi.fn() }));

import type { GateOneConfig } from "@/config/gate-one";
import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";
import { gateOneMet, gateOnePasses, type GateOneCounts } from "@/lib/gate-one";
import { checkOwnAiEntry, OWN_AI_NOT_SAVED, OWN_AI_SAVED } from "@/lib/gate-one-answers";
import type { GateOneView } from "@/lib/gate-one-sql";
import { GateOneBlock } from "./gate-one-block";

// The Gate 1 block is part of an admin page (spec step 299): plain operational words only. Whatever
// the founders' open choices say, before and after the gate day, with #2 met or not, and in every
// message the #6 form can show, nothing on it reads as legal, consent or privacy wording.

const NOT_PLAIN = /consent|privacy|legal|lawyer|counsel|terms of|authoriz/i;

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

const BELOW: GateOneCounts = {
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
// #2 met, and #1 before Plaid's ten trial links were used.
const MET: GateOneCounts = {
  ...BELOW,
  linked: { ...BELOW.linked, tenthPlaidLinkAt: null },
  approved: { ...BELOW.approved, approved: 5 },
};

function view(counts: GateOneCounts, final: boolean, config: GateOneConfig): GateOneView {
  const met = gateOneMet(counts, config);
  return {
    kind: "set",
    startDay: "2009-01-05",
    gateDay: "2009-03-31",
    asOf: new Date("2009-03-20T12:00:00Z"),
    final,
    started: true,
    counts,
    met,
    pass: gateOnePasses(met, config),
    slots: { used: 10, limit: 10 },
  };
}

// Each of the founders' four open choices on and off: 16 configs.
const CONFIGS: GateOneConfig[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(
  (bits) => ({
    ...AS_WRITTEN,
    ownAiCountsTowardThree: (bits & 1) !== 0,
    canPassWithLinkedMissed: (bits & 2) !== 0,
    practiceSweepYesesCount: (bits & 4) !== 0,
    aiProposalApprovalsCount: (bits & 8) !== 0,
  }),
);

describe("the Gate 1 block's words", () => {
  it("are plain operational words for every open choice, with or without numbers", () => {
    let rendered = 0;
    for (const config of CONFIGS) {
      const views: GateOneView[] = [
        { kind: "unset" },
        { kind: "invalid" },
        ...[BELOW, MET].flatMap((counts) => [
          view(counts, false, config),
          view(counts, true, config),
        ]),
      ];
      for (const v of views) {
        const words = text(renderToStaticMarkup(<GateOneBlock view={v} config={config} />));
        expect(words, JSON.stringify({ config, kind: v.kind })).not.toMatch(NOT_PLAIN);
        rendered++;
      }
    }
    expect(rendered).toBe(16 * 6);
  });

  it("are plain in every message the #6 form can show", () => {
    const now = new Date("2026-12-18T15:00:00Z");
    const refusals = [
      { asked: "", saidYes: "0", askedOn: "2026-12-01" },
      { asked: "5", saidYes: "x", askedOn: "2026-12-01" },
      { asked: "5", saidYes: "6", askedOn: "2026-12-01" },
      { asked: "5", saidYes: "1", askedOn: "2026-02-30" },
      { asked: "5", saidYes: "1", askedOn: "2026-12-19" },
    ].map((fields) => {
      const checked = checkOwnAiEntry(fields, now);
      if (checked.ok) throw new Error(`took ${JSON.stringify(fields)}`);
      return checked.message;
    });
    // Each refusal says something different.
    expect(new Set(refusals).size).toBe(refusals.length);
    for (const message of [OWN_AI_SAVED, OWN_AI_NOT_SAVED, ...refusals]) {
      expect(message).not.toMatch(NOT_PLAIN);
    }
  });
});
