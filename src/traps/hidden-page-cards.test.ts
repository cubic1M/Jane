import { describe, expect, it } from "vitest";
import { PERSON_IDS } from "@/config/people";
import { DETECTORS } from "@/detectors";
import { buildProfile } from "@/profile/build";
import { inputFor } from "@/profile/sample";
import { forTheBeta } from "@/lib/suggestions";
import { MADE_PEOPLE } from "./__fixtures__/detector-traps";
import { HIDDEN_PAGE_CARDS } from "./__fixtures__/hidden-page-cards";

// A true card is never dropped silently because of where its button points: a detector whose card
// the beta withholds (its button promises a task on a hidden page, src/config/hidden-pages.ts) is
// listed once in HIDDEN_PAGE_CARDS with what a person loses. Tried on every person the traps know.

const key = (d: { capability: string; topic: string }) => `${d.capability}:${d.topic}`;
const people = [
  ...PERSON_IDS.map((id) => () => inputFor(id)),
  ...Object.values(MADE_PEOPLE)
    .flatMap((m) => [...(m.fires ?? []), ...(m.silent ?? [])])
    .map((p) => p.data),
];

const withheld = new Set<string>();
for (const d of DETECTORS) {
  for (const make of people) {
    const data = make();
    const s = d.detect({ profile: buildProfile(data), data, advice: false });
    if (s && forTheBeta([s]).length === 0) {
      withheld.add(key(d));
      break;
    }
  }
}

describe("cards withheld because their button goes to a hidden page", () => {
  it("lists every one found, with a reason", () => {
    const unlisted = [...withheld].filter((k) => !HIDDEN_PAGE_CARDS[k]);
    expect(
      unlisted,
      `withheld by a hidden page but not in src/traps/__fixtures__/hidden-page-cards.ts: ${unlisted.join(", ")}`,
    ).toEqual([]);
  });
  it("lists only cards that are still withheld", () => {
    const stale = Object.entries(HIDDEN_PAGE_CARDS)
      .filter(([k, c]) => c.found !== false && !withheld.has(k))
      .map(([k]) => k);
    expect(stale, "no longer withheld (the page is back or the button changed): take off").toEqual(
      [],
    );
  });
  it("gives each a reason that says what a person loses", () => {
    for (const [k, c] of Object.entries(HIDDEN_PAGE_CARDS)) {
      expect(c.loses.length, k).toBeGreaterThan(20);
    }
  });
});
