import { describe, expect, it } from "vitest";
import { PERSON_IDS } from "@/config/people";
import { FINDING_TRAPS } from "@/traps/__fixtures__/finding-traps";
import { detectionInputOfSample } from "@/traps/__fixtures__/sample-detection";
import { checkCandidates } from "./check";
import { detect } from "./detect";
import type { Candidate, DetectionInput } from "./types";

// Gate 2: the checker on every Finding card. Real cards pass; a card whose evidence or claim does
// not hold against the raw transactions is dropped.

const verdict = (input: DetectionInput, candidates: Candidate[]) =>
  checkCandidates(input, candidates);

describe("the checker keeps every card the rules make for the trap people", () => {
  for (const [type, set] of Object.entries(FINDING_TRAPS)) {
    for (const t of set.fires) {
      it(`${type}: ${t.name}`, () => {
        const found = detect(t.data);
        const { dropped } = verdict(t.data, found);
        expect(dropped.map((d) => [d.candidate.type, d.reason])).toEqual([]);
      });
    }
  }
});

describe("the checker keeps every card the rules make for the eight sample people", () => {
  for (const id of PERSON_IDS) {
    it(id, () => {
      const data = detectionInputOfSample(id);
      const { dropped, kept } = verdict(data, detect(data));
      expect(dropped.map((d) => [d.candidate.type, d.candidate.key, d.reason])).toEqual([]);
      expect(kept.length).toBeGreaterThan(0);
    });
  }
});

// A card with a claim its data does not support.
describe("the checker drops what the data does not support", () => {
  const firesOf = (type: string) =>
    Object.entries(FINDING_TRAPS)
      .filter(([k]) => k === type)
      .flatMap(([, s]) => s.fires)
      .map((t) => ({ data: t.data, cards: detect(t.data).filter((c) => c.type === type) }));

  const dropsWhen = (type: string, tamper: (c: Candidate) => Candidate) => {
    const cases = firesOf(type).filter((c) => c.cards.length > 0);
    expect(cases.length).toBeGreaterThan(0);
    for (const { data, cards } of cases) {
      const { dropped } = verdict(data, cards.map(tamper));
      expect(dropped.length, `${type} was kept after tampering`).toBe(cards.length);
    }
  };

  it("a card whose evidence transaction is not in the data", () => {
    for (const type of [
      "subscription_review",
      "trial_conversion",
      "bank_fees",
      "duplicate_charge",
    ]) {
      dropsWhen(type, (c) => {
        const key = Array.isArray(c.evidence.charges) ? "charges" : "transactions";
        const rows = (c.evidence[key] as { id: string }[]).map((r, i) =>
          i === 0 ? { ...r, id: "tx_not_there" } : r,
        );
        return { ...c, evidence: { ...c.evidence, [key]: rows } };
      });
    }
  });

  it("a saving larger than what the person pays a year for the thing", () => {
    for (const type of ["subscription_review", "price_increase", "bill_negotiation"]) {
      dropsWhen(type, (c) => ({ ...c, annualSavingsCents: (c.annualSavingsCents ?? 1000) * 100 }));
    }
  });

  it("a trial whose second charge is not the refund", () => {
    dropsWhen("trial_conversion", (c) => ({ ...c, annualSavingsCents: 1 }));
  });

  it("a price rise where the last charge is not higher", () => {
    dropsWhen("price_increase", (c) => ({
      ...c,
      evidence: { ...c.evidence, priorAverageCents: Number(c.evidence.lastAmountCents) + 1 },
    }));
  });

  it("a subscription card that rests on one charge", () => {
    dropsWhen("subscription_review", (c) => ({
      ...c,
      evidence: {
        ...c.evidence,
        charges: (c.evidence.charges as Candidate["evidence"][]).slice(0, 1),
      },
    }));
  });

  it("a monthly card that claims a weekly pace to inflate its saving", () => {
    dropsWhen("subscription_review", (c) => ({
      ...c,
      evidence: { ...c.evidence, frequency: "WEEKLY" },
      annualSavingsCents: Number(c.evidence.lastAmountCents) * 52,
    }));
  });

  it("a price rise whose last charge is not the one the charges end on", () => {
    dropsWhen("price_increase", (c) => ({
      ...c,
      evidence: { ...c.evidence, lastAmountCents: Number(c.evidence.lastAmountCents) + 500 },
    }));
  });

  it("a price rise whose steady price before is not the one the charges show", () => {
    dropsWhen("price_increase", (c) => ({
      ...c,
      evidence: { ...c.evidence, priorAverageCents: Number(c.evidence.priorAverageCents) + 150 },
    }));
  });

  it("a double charge that names one transaction twice", () => {
    dropsWhen("duplicate_charge", (c) => {
      const [first] = c.evidence.charges as Candidate["evidence"][];
      return { ...c, evidence: { ...c.evidence, charges: [first!, first!] } };
    });
  });

  it("fees with no total at all", () => {
    dropsWhen("bank_fees", (c) => {
      const { totalCents: _total, ...rest } = c.evidence;
      return { ...c, evidence: rest };
    });
  });

  it("fees whose total is not the lines' sum", () => {
    dropsWhen("bank_fees", (c) => ({ ...c, evidence: { ...c.evidence, totalCents: 1 } }));
  });

  it("a charge after cancel that is from before the cancel", () => {
    dropsWhen("charge_after_cancel", (c) => ({
      ...c,
      evidence: { ...c.evidence, cancelledOn: "2099-01-01" },
    }));
  });

  it("cash 'extra' beyond the balance", () => {
    dropsWhen("idle_cash", (c) => ({
      ...c,
      evidence: { ...c.evidence, excessCents: 99_999_999_99 },
    }));
  });
});

// The cards the checker holds back that are meant to be held, each with why. A card held for any
// other reason is a bug in the checker or the rule (held-deploy 82739de found two only by rescanning
// 66 people on both versions): the set of cards with the checker on is the set with it off.
const INTENDED_HOLDS: readonly { person: string; card: string; why: string }[] = [];

describe("the checker holds back nothing it is not meant to", () => {
  const everyone = [
    ...Object.entries(FINDING_TRAPS).flatMap(([type, set]) =>
      [...set.fires, ...set.silent].map((t) => ({ person: `${type}: ${t.name}`, data: t.data })),
    ),
    ...PERSON_IDS.map((id) => ({ person: `sample ${id}`, data: detectionInputOfSample(id) })),
  ];
  it("holds only the listed cards, for the trap people and the sample people", () => {
    const held = everyone.flatMap(({ person, data }) =>
      checkCandidates(data, detect(data)).dropped.map((d) => ({
        person,
        card: `${d.candidate.type}|${d.candidate.key}`,
      })),
    );
    const meant = INTENDED_HOLDS.map(({ person, card }) => ({ person, card }));
    expect(held).toEqual(meant);
  });
});

describe("the checker agrees with the Subscriptions page", () => {
  it("drops a subscription card for a merchant the page does not list", () => {
    const data = FINDING_TRAPS.subscription_review.fires[0]!.data;
    const [card] = detect(data).filter((c) => c.type === "subscription_review");
    expect(verdict(data, [card!]).dropped).toEqual([]);
    const ghost = { ...card!, key: "merchant:a-merchant-with-no-row" };
    expect(verdict(data, [ghost]).dropped.map((d) => d.reason)).toEqual([
      "merchant:a-merchant-with-no-row is not on the Subscriptions page",
    ]);
  });
});
