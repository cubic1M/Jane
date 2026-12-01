import { describe, expect, it } from "vitest";
import { collectorKind } from "@/config/detectors-debt";
import {
  AGENCIES,
  FILED_AS_A_CATCH_ALL,
  NAMED,
  SAYS_SOMETHING_ELSE,
  SHOPS_AND_HAULERS,
} from "./__fixtures__/collector-lines";
import { narrowingLosses, wideningGains } from "./narrowing-check";

// The narrowing and widening checks for the collection-payment card against the reading LIVE in production
// (192ff5a): its words alone, whatever the category. Keyed "NAME | category".
const LIVE =
  /\b(?:portfolio recovery|midland (?:credit|funding)|encore capital|lvnv|cavalry|asset acceptance|collections|collection (?:agency|bureau|services?)|recovery (?:assoc|services)|credit collection)\b/i;
const live = (key: string) => LIVE.test(key.split(" | ")[0]!);
const now = (key: string) => {
  const [name, pfc] = key.split(" | ") as [string, string];
  return collectorKind(name, pfc === "none" ? null : pfc) !== null;
};
const KEYS = [...AGENCIES, ...NAMED, ...SHOPS_AND_HAULERS].flatMap((n) =>
  [...FILED_AS_A_CATCH_ALL, ...SAYS_SOMETHING_ELSE].map((p) => `${n} | ${p ?? "none"}`),
);
const nameOf = (key: string) => key.split(" | ")[0]!;
const LOST: Record<string, string> = Object.fromEntries(
  KEYS.filter((k) => live(k) && !now(k)).map((k) => [
    k,
    SHOPS_AND_HAULERS.includes(nameOf(k))
      ? "a hauler, shop, museum or toll road, not a collector (walker 12-01, #2487)"
      : "the bank's own category says what it is (utilities, waste, shopping, transport, tolls, entertainment, automotive, education, insurance, storage...), not a debt payment (#2487)",
  ]),
);
const GAINED: Record<string, string> = Object.fromEntries(
  KEYS.filter((k) => !live(k) && now(k)).map((k) => [
    k,
    "a real agency by its name plus a business word, or a named agency (walker 12-01, #2487)",
  ]),
);

describe("collectors against the live reading", () => {
  it("loses nothing live caught unless it is a hauler, a shop or a category that says otherwise", () => {
    expect(narrowingLosses(live, now, KEYS, LOST)).toEqual([]);
    // No real agency under a catch-all category (general services included) is on the lost list.
    for (const k of Object.keys(LOST)) {
      const [name, pfc] = k.split(" | ") as [string, string];
      const catchAll = FILED_AS_A_CATCH_ALL.includes(pfc === "none" ? null : pfc);
      expect(AGENCIES.includes(name) && catchAll, k).toBe(false);
    }
  });
  it("gains nothing live missed unless listed, and never a hauler or shop", () => {
    expect(wideningGains(live, now, KEYS, GAINED)).toEqual([]);
    for (const k of Object.keys(GAINED))
      expect(SHOPS_AND_HAULERS.includes(nameOf(k)), k).toBe(false);
  });
});
