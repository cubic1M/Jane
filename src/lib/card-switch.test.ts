import { describe, expect, it } from "vitest";
import {
  CARD_SWITCH_MIN_SHOWINGS,
  CARD_SWITCH_NO_SHARE,
  CARD_SWITCH_WINDOW_SHOWINGS,
} from "@/config/detection";
import { CARD_STATUS, cardStatus, findingCardId, suggestionCardId } from "@/config/card-status";
import { opsCodeOf, verdicts, type Showing } from "./card-switch";

// Gate 4: a card type switches itself off when its people keep answering "no".

const showings = (id: string, no: number, total: number): Showing[] =>
  Array.from({ length: total }, (_, i) => ({ id, no: i < no }));

describe("when a card type switches itself off", () => {
  it("not before it has been shown enough, whatever the answers", () => {
    const [v] = verdicts(
      showings("a:b", CARD_SWITCH_MIN_SHOWINGS - 1, CARD_SWITCH_MIN_SHOWINGS - 1),
    );
    expect(v).toMatchObject({ shown: CARD_SWITCH_MIN_SHOWINGS - 1, share: 1, off: false });
  });

  it("when more than the share of its showings were a no", () => {
    const total = CARD_SWITCH_MIN_SHOWINGS;
    const half = Math.floor(total * CARD_SWITCH_NO_SHARE);
    expect(verdicts(showings("a:b", half, total))[0]!.off).toBe(false);
    expect(verdicts(showings("a:b", half + 1, total))[0]!.off).toBe(true);
  });

  it("looks only at the newest showings (the input is newest first)", () => {
    // The newest window all yes, then older ones all no: on.
    const recent = showings("a:b", 0, CARD_SWITCH_WINDOW_SHOWINGS);
    const older = showings("a:b", 200, 200);
    const [v] = verdicts([...recent, ...older]);
    expect(v).toMatchObject({ shown: CARD_SWITCH_WINDOW_SHOWINGS, no: 0, off: false });
  });

  it("judges each card type on its own", () => {
    const all = verdicts([...showings("a:b", 30, 30), ...showings("c:d", 0, 30)]);
    expect(all.map((v) => [v.id, v.off])).toEqual([
      ["a:b", true],
      ["c:d", false],
    ]);
  });
});

describe("card ids and silent first", () => {
  it("names a Finding type and a suggestion", () => {
    expect(findingCardId("trial_conversion")).toBe("finding:trial_conversion");
    expect(suggestionCardId({ capability: "subscriptions", topic: "price_increase" })).toBe(
      "subscriptions:price_increase",
    );
  });

  it("is live unless a type is registered as silent", () => {
    expect(cardStatus("subscriptions:price_increase")).toBe("live");
    for (const status of Object.values(CARD_STATUS)) expect(["live", "silent"]).toContain(status);
  });

  it("writes the ops code as SHOUTING_SNAKE", () => {
    expect(opsCodeOf("finding:trial_conversion")).toBe("FINDING_TRIAL_CONVERSION");
    expect(opsCodeOf("taxes:student_loan_interest")).toBe("TAXES_STUDENT_LOAN_INTEREST");
  });
});
