import { describe, expect, it } from "vitest";
import { DETECTORS } from "@/detectors";
import { promisesHiddenPage } from "@/config/hidden-pages";
import { tellsThemToAct } from "@/lib/real-account-text";
import { buildProfile } from "@/profile/build";
import { MADE_SPENDING_BILLS } from "@/traps/__fixtures__/spending-bills-traps";

// The low balance card says a fact with its figures and opens a page a beta person can open.
const detector = DETECTORS.find(
  (d) => d.capability === "safe_to_spend" && d.topic === "low_balance",
)!;
const people = MADE_SPENDING_BILLS["safe_to_spend:low_balance"]!.fires!;

describe("the low balance card's words", () => {
  for (const p of people) {
    it(`${p.name}: a hedged fact, no instruction, a page that opens`, () => {
      const data = p.data();
      const s = detector.detect({ profile: buildProfile(data), data, advice: false })!;
      expect(s.title).toMatch(
        /covers (about \d+ weeks?|under a week) of your regular bills|overdrawn/,
      );
      for (const text of [s.title, s.headline, s.short, s.why])
        expect(tellsThemToAct(text)).toBe(false);
      expect(s.action.href).toBe("/bills");
      expect(promisesHiddenPage(s.action)).toBe(false);
    });
  }
});
