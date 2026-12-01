import { describe, expect, it } from "vitest";
import { isPrivateCoverLine } from "@/config/insurance";
import { COVER_GAINED, COVER_LOST } from "./__fixtures__/private-cover-lists";
import { COVER_FIRES, COVER_SILENT } from "./__fixtures__/private-cover-lines";
import { narrowingLosses, wideningGains } from "./narrowing-check";

// Narrowing and widening checks (src/traps/narrowing-check.ts) for what counts as private cover, against the
// reading LIVE in production (192ff5a): a line with a private-plan word (LIFE, TERM, HEALTHCARE, MARKETPLACE,
// BLUE CROSS, AETNA, INDIVIDUAL PLAN) in the insurance category, or with that word AND life / health in its
// name with no category. Every line the live reading counted and this does not is on COVER_LOST with its
// reason; every line this counts and the live one did not is on COVER_GAINED with its reason. Names are keyed
// "DESCRIPTION | category". (The recurrence rule is a second gate, tried in src/detectors/private-cover.test.ts.)
const PRIVATE_PLAN = /LIFE|TERM|HEALTHCARE|MARKETPLACE|BLUE CROSS|AETNA|INDIVIDUAL PLAN/i;
const LIVE = (key: string): boolean => {
  const [description, pfc] = key.split(" | ") as [string, string];
  return (
    PRIVATE_PLAN.test(description) &&
    (pfc === "GENERAL_SERVICES_INSURANCE" || /LIFE|HEALTH/i.test(description))
  );
};
const NEW = (key: string): boolean => {
  const [description, pfc] = key.split(" | ") as [string, string];
  return isPrivateCoverLine(description, pfc === "none" ? null : pfc);
};
const KEYS = [...COVER_FIRES, ...COVER_SILENT].map(([d, p]) => `${d} | ${p ?? "none"}`);

describe("private cover against the live reading", () => {
  it("loses no line the live reading counted unless listed with a reason", () => {
    expect(narrowingLosses(LIVE, NEW, KEYS, COVER_LOST)).toEqual([]);
  });
  it("gains no line the live reading missed unless listed with a reason", () => {
    expect(wideningGains(LIVE, NEW, KEYS, COVER_GAINED)).toEqual([]);
  });
  it("has no stale entry on either list", () => {
    for (const k of Object.keys(COVER_LOST))
      expect(narrowingLosses(LIVE, NEW, [k]), k).toEqual([k]);
    for (const k of Object.keys(COVER_GAINED))
      expect(wideningGains(LIVE, NEW, [k]), k).toEqual([k]);
  });
  it("keeps every real insurer on the must-fire list", () => {
    for (const [d, p] of COVER_FIRES) expect(isPrivateCoverLine(d, p), d).toBe(true);
    for (const [d, p] of COVER_SILENT) expect(isPrivateCoverLine(d, p), d).toBe(false);
  });
});
