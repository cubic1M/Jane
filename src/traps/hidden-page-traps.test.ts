import { describe, expect, it } from "vitest";
import { DETECTORS } from "@/detectors";
import { buildProfile } from "@/profile/build";
import { forTheBeta } from "@/lib/suggestions";
import { LOW_BALANCE_PEOPLE } from "./__fixtures__/spending-bills-traps";

// Cards whose page is hidden in the beta (src/config/hidden-pages.ts) are withheld from real
// people, so the generic traps cannot reach them. Their people are tried at the detector here, and
// the withholding is pinned: when the page returns this fails, and the people move into the traps.
const detector = DETECTORS.find(
  (d) => d.capability === "safe_to_spend" && d.topic === "low_balance",
)!;
const card = (data: Parameters<typeof buildProfile>[0]) =>
  detector.detect({ profile: buildProfile(data), data, advice: false });

describe("safe_to_spend:low_balance (its page is hidden)", () => {
  for (const p of LOW_BALANCE_PEOPLE.fires ?? []) {
    it(`fires for ${p.name} (${p.why}), and the beta withholds it`, () => {
      const s = card(p.data());
      expect(s).not.toBeNull();
      expect(forTheBeta([s!])).toEqual([]);
    });
  }
  for (const p of LOW_BALANCE_PEOPLE.silent ?? []) {
    it(`stays silent for ${p.name} (${p.why})`, () => {
      expect(card(p.data())).toBeNull();
    });
  }
});
