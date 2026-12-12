import { describe, expect, it } from "vitest";
import { MAX_ROUNDS } from "@/config/negotiation";
import { decide, NEXTS, type DecideContext, type Progress } from "./decide";
import { tierOf, type Offer, type Reading } from "./offer";

const CURRENT = 10000;
const base: Offer = {
  monthlyCents: 9000,
  months: null,
  contractMonths: 0,
  serviceChange: "none",
  creditCents: 0,
  feesRemoved: [],
  leaving: false,
};
const fresh: Progress = { round: 1, pushedBackNoContract: false, evidenceUsed: false, calls: 0 };
const ctx = (
  over: Partial<Omit<DecideContext, "progress">> & { progress?: Partial<Progress> } = {},
): DecideContext => ({
  currentCents: CURRENT,
  limits: { targetCents: 7000, acceptCents: 9000 },
  evidenceAvailable: true,
  ...over,
  progress: { ...fresh, ...over.progress },
});
const offer = (over: Partial<Offer>): Reading => ({ kind: "offer", offer: { ...base, ...over } });

describe("tiers", () => {
  it("A: lower, same service, no new commitment (a limited promo is still A)", () => {
    expect(tierOf(base, CURRENT)).toBe("A");
    expect(tierOf({ ...base, months: 12 }, CURRENT)).toBe("A");
  });
  it("B: lower, with a contract", () =>
    expect(tierOf({ ...base, contractMonths: 24 }, CURRENT)).toBe("B"));
  it("C: less service, different service, or no lower price", () => {
    expect(tierOf({ ...base, serviceChange: "less" }, CURRENT)).toBe("C");
    expect(tierOf({ ...base, serviceChange: "different" }, CURRENT)).toBe("C");
    expect(tierOf({ ...base, monthlyCents: CURRENT, creditCents: 2500 }, CURRENT)).toBe("C");
  });
  it("D: leaving", () => expect(tierOf({ ...base, leaving: true }, CURRENT)).toBe("D"));
});

describe("a tier A offer", () => {
  it("is accepted at or below the accept line", () => {
    expect(decide(offer({ monthlyCents: 9000 }), ctx()).next).toBe("accept");
    expect(decide(offer({ monthlyCents: 8000 }), ctx()).next).toBe("accept");
  });
  it("above the accept line is pushed back while rounds are left, then goes to the owner", () => {
    const v = decide(offer({ monthlyCents: 9500 }), ctx());
    expect([v.next, v.angle]).toEqual(["push_back", "lower"]);
    expect(
      decide(offer({ monthlyCents: 9500 }), ctx({ progress: { round: MAX_ROUNDS } })).next,
    ).toBe("ask_owner");
  });
});

describe("a price that ends", () => {
  it("is the owner's, not Jane's, when it holds under 12 months", () => {
    for (const months of [1, 6, 11]) {
      const v = decide(offer({ monthlyCents: 8000, months }), ctx());
      expect([v.next, v.why]).toEqual(["ask_owner", ["lower_price", "price_ends_soon"]]);
      expect(v.options.find((o) => o.code === "accept")?.blockedBy).toBe("price_ends_soon");
    }
  });
  it("is Jane's to accept at 12 months or more, or with no end", () => {
    for (const months of [12, 24, null]) {
      expect(decide(offer({ monthlyCents: 8000, months }), ctx()).next).toBe("accept");
    }
  });
});

describe("a vendor that won't move", () => {
  const same = { monthlyCents: 9500 };
  const last = { ...base, ...same };
  it("is not pushed again: a tier A above the line goes to the owner now", () => {
    const v = decide(offer(same), ctx({ progress: { round: 2, lastOffer: last } }));
    expect([v.next, v.why]).toEqual(["ask_owner", ["above_accept_line", "vendor_not_moving"]]);
    expect(v.options.find((o) => o.code === "push_back")?.blockedBy).toBe("vendor_not_moving");
  });
  it("and so is one that says it is the best or final", () => {
    expect(decide(offer({ ...same, final: true }), ctx()).next).toBe("ask_owner");
  });
  it("goes back to the owner for a tier C", () => {
    const c = { monthlyCents: 7500, serviceChange: "less" as const };
    const v = decide(offer(c), ctx({ progress: { round: 2, lastOffer: { ...base, ...c } } }));
    expect([v.next, v.why]).toEqual(["hand_off", ["less_or_different", "vendor_not_moving"]]);
  });
  it("is still pushed when it moved", () => {
    const v = decide(
      offer({ monthlyCents: 9400 }),
      ctx({ progress: { round: 2, lastOffer: last } }),
    );
    expect(v.next).toBe("push_back");
  });
});

describe("a tier B offer", () => {
  const b = offer({ monthlyCents: 8000, contractMonths: 24, months: 12 });
  it("is pushed back once for the same price without the contract, then always asks the owner", () => {
    const first = decide(b, ctx());
    expect([first.next, first.angle]).toEqual(["push_back", "no_contract"]);
    expect(decide(b, ctx({ progress: { pushedBackNoContract: true } })).next).toBe("ask_owner");
  });
  it("is never accepted by Jane, even far below the accept line", () => {
    for (const progress of [{}, { pushedBackNoContract: true }, { round: MAX_ROUNDS }]) {
      expect(
        decide(offer({ monthlyCents: 100, contractMonths: 12 }), ctx({ progress })).next,
      ).not.toBe("accept");
    }
  });
});

describe("tier C and D", () => {
  it("C is pushed back while rounds are left, then handed over with what was offered", () => {
    const c = offer({ serviceChange: "less", monthlyCents: 7500 });
    expect(decide(c, ctx()).next).toBe("push_back");
    expect(decide(c, ctx({ progress: { round: MAX_ROUNDS } })).next).toBe("hand_off");
  });
  it("a credit alone is C", () => {
    expect(decide(offer({ monthlyCents: CURRENT, creditCents: 2500 }), ctx()).tier).toBe("C");
  });
  it("D is never accepted, never asked, never pushed", () => {
    const v = decide(offer({ leaving: true }), ctx());
    expect([v.next, v.tier]).toEqual(["hand_off", "D"]);
  });
});

describe("a refusal climbs the ladder", () => {
  const refusal: Reading = { kind: "refusal" };
  it("evidence, then a call, then the owner", () => {
    expect(decide(refusal, ctx()).next).toBe("push_back");
    expect(decide(refusal, ctx()).angle).toBe("evidence");
    expect(decide(refusal, ctx({ progress: { evidenceUsed: true, round: 2 } })).next).toBe("call");
    expect(
      decide(refusal, ctx({ progress: { evidenceUsed: true, calls: 1, round: 3 } })).next,
    ).toBe("hand_off");
  });
  it("skips evidence when the bill has none", () => {
    expect(decide(refusal, ctx({ evidenceAvailable: false })).next).toBe("call");
  });
  it("stops when the rounds are spent", () => {
    expect(decide(refusal, ctx({ progress: { round: MAX_ROUNDS } })).next).toBe("hand_off");
  });
  it("is not an offer: it says so in the record", () => {
    const v = decide(refusal, ctx());
    expect(v.tier).toBeNull();
    expect(v.options.find((o) => o.code === "accept")?.blockedBy).toBe("not_an_offer");
  });
});

describe("a reply that can't be placed", () => {
  it("goes to the owner", () => {
    const v = decide({ kind: "unclear" }, ctx());
    expect([v.next, v.why]).toEqual(["hand_off", ["cannot_place_reply"]]);
  });
});

describe("every record", () => {
  const readings: Reading[] = [
    { kind: "refusal" },
    { kind: "unclear" },
    offer({}),
    offer({ monthlyCents: 9500 }),
    offer({ contractMonths: 24 }),
    offer({ serviceChange: "less" }),
    offer({ leaving: true }),
  ];
  it("lists all five options, one open, the one taken, and a rule for each other", () => {
    for (const reading of readings) {
      for (const progress of [
        {},
        { round: MAX_ROUNDS },
        { evidenceUsed: true },
        { evidenceUsed: true, calls: 1 },
      ]) {
        const v = decide(reading, ctx({ progress }));
        expect(v.options.map((o) => o.code)).toEqual([...NEXTS]);
        const open = v.options.filter((o) => o.open);
        expect(open.map((o) => o.code)).toEqual([v.next]);
        for (const o of v.options.filter((o) => !o.open)) expect(o.blockedBy).toMatch(/^[a-z_]+$/);
      }
    }
  });
});

describe("property: Jane never accepts above the accept line or a tier B, C or D", () => {
  // A small deterministic generator, so a failure replays.
  let seed = 20261212;
  const rand = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };

  it("over many generated offers and limits", () => {
    for (let i = 0; i < 20000; i++) {
      const current = 1000 + rand(200000);
      const accept = 1 + rand(current - 1);
      const target = 1 + rand(accept);
      const o: Offer = {
        monthlyCents: rand(current * 2),
        months: rand(2) ? null : 1 + rand(36),
        contractMonths: rand(3) === 0 ? 12 * (1 + rand(3)) : 0,
        contractUnknown: rand(8) === 0,
        final: rand(6) === 0,
        serviceChange: (["none", "none", "less", "different"] as const)[rand(4)]!,
        creditCents: rand(3) === 0 ? rand(5000) : 0,
        feesRemoved: rand(4) === 0 ? [{ code: "paper_bill", cents: rand(500) }] : [],
        leaving: rand(10) === 0,
      };
      const progress: Progress = {
        round: 1 + rand(MAX_ROUNDS),
        pushedBackNoContract: rand(2) === 0,
        evidenceUsed: rand(2) === 0,
        calls: rand(2),
        lastOffer: rand(3) === 0 ? o : null,
      };
      const reading: Reading = rand(12) === 0 ? { kind: "refusal" } : { kind: "offer", offer: o };
      const v = decide(reading, {
        currentCents: current,
        limits: { targetCents: target, acceptCents: accept },
        progress,
        evidenceAvailable: rand(2) === 0,
      });
      expect(v.options.filter((x) => x.open).map((x) => x.code)).toEqual([v.next]);
      if (v.next === "accept") {
        expect(reading.kind).toBe("offer");
        expect(tierOf(o, current)).toBe("A");
        expect(o.monthlyCents).toBeLessThanOrEqual(accept);
        expect(o.monthlyCents).toBeLessThan(current);
        expect(o.contractMonths).toBe(0);
        expect(o.contractUnknown ?? false).toBe(false);
        expect(o.months === null || o.months >= 12).toBe(true);
        expect(o.serviceChange).toBe("none");
        expect(o.leaving).toBe(false);
      }
    }
  });
});
