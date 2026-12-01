import { describe, expect, it } from "vitest";
import { DEBT_DETECTOR_RATES as D } from "@/config/detectors-debt";
import { DETECTORS } from "@/detectors";
import { buildProfile } from "@/profile/build";
import { built, line, account } from "@/traps/__fixtures__/built";

// A payee known only by the word "collection" is a guess: low confidence, never urgent.
const detector = DETECTORS.find((d) => d.topic === "credit_report_errors")!;
const card = (text: string, pfc: string | null = null) => {
  const data = built("p", "", () => ({
    accounts: [account("chk", "checking", 500_000)],
    transactions: [line("chk", 20, 15_000, text, pfc)],
  })).data();
  return detector.detect({ profile: buildProfile(data), data, advice: false });
};

describe("the collection card, by what the name shows", () => {
  it("a named agency is sure and urgent", () => {
    const s = card("PORTFOLIO RECOVERY ASSOC")!;
    expect(s.urgency).toBe("now");
    expect(s.confidence.percent).toBeGreaterThan(D.collectorWordsOnlyPercent);
  });
  it("the word alone is a guess: low and not urgent, and says so", () => {
    const s = card("TRANSWORLD COLLECTION CO")!;
    expect(s.urgency).not.toBe("now");
    expect(s.confidence.percent).toBeLessThanOrEqual(D.collectorWordsOnlyPercent);
    expect(s.why).toMatch(/can be a debt collector, or a shop, a hauler or a toll road/);
    expect(s.short).not.toMatch(/collection agency/);
  });
  it("a hauler filed as waste is no card", () => {
    expect(
      card("ACE TRASH COLLECTION INC", "RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT"),
    ).toBeNull();
  });
});
