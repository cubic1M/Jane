import { describe, expect, it } from "vitest";
import { AS_OF, CARD, CHECKING, input, plaidStream, tx } from "./__fixtures__/build";
import { checkCandidates } from "./check";
import { detect } from "./detect";
import { recurringCharges } from "./subscriptions";
import type { Candidate } from "./types";
import { addDays } from "./units";

// Held-deploy 6a3d7e2: two bank streams at one merchant at different prices (Spotify $16.99 and $5.99,
// Apple $10.99 and $2.99, all monthly; the page lists all four) share the key merchant:<name>. Each card
// finds the page row of its own stream (its key and its price), not the merchant's cheapest.

type Kind = { merchant: string; pfc: string };
const SPOTIFY: Kind = { merchant: "Spotify", pfc: "ENTERTAINMENT_MUSIC_AND_AUDIO" };
const APPLE: Kind = { merchant: "Apple", pfc: "ENTERTAINMENT_TV_AND_MOVIES" };
const INSURER: Kind = { merchant: "State Farm", pfc: "GENERAL_SERVICES_INSURANCE" };
const PHONE: Kind = { merchant: "Verizon Wireless", pfc: "RENT_AND_UTILITIES_TELEPHONE" };

const stream = (n: string, account: string, who: Kind, cents: number) =>
  plaidStream({
    id: `row${n}`,
    plaidStreamId: `plaid${n}`,
    accountId: account,
    merchantName: who.merchant,
    lastAmountCents: cents,
    averageAmountCents: cents,
    pfcDetailed: who.pfc,
    transactionIds: [`${n}a`, `${n}b`, `${n}c`],
  });

const twoStreams = (who: Kind, dear: number, cheap: number, dearFirst = true) => {
  const a = stream("1", CARD.id, who, dear);
  const b = stream("2", CHECKING.id, who, cheap);
  return input({ recurringStreams: dearFirst ? [a, b] : [b, a] });
};

const tx_ = (ids: string[], cents: number[]) =>
  ids.map((id, i) =>
    tx({
      id,
      plaidTransactionId: id,
      accountId: CARD.id,
      date: addDays(AS_OF, -(ids.length - 1 - i) * 30),
      amountCents: cents[i]!,
      description: "APPLE.COM/BILL",
      merchantName: "Apple",
      pfcPrimary: "ENTERTAINMENT",
      pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
    }),
  );

const held = (data: ReturnType<typeof input>, cards: Candidate[]) =>
  checkCandidates(data, cards, "hold").dropped.map((d) => `${d.candidate.key}: ${d.reason}`);

describe("two streams at one merchant keep their cards", () => {
  it("the page lists both, under one key", () => {
    const rows = recurringCharges(twoStreams(SPOTIFY, 1_699, 599)).filter(
      (r) => r.merchantKey === "spotify",
    );
    expect(rows.map((r) => r.lastAmountCents).sort((a, b) => a - b)).toEqual([599, 1_699]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(1);
  });

  const cases: [string, Kind, number, number][] = [
    ["Spotify $16.99 and $5.99", SPOTIFY, 1_699, 599],
    ["Apple $10.99 and $2.99", APPLE, 1_099, 299],
    ["an insurer, two policies", INSURER, 14_000, 4_500],
    ["a phone carrier, two lines", PHONE, 18_000, 11_000],
  ];
  for (const [name, who, dear, cheap] of cases) {
    for (const dearFirst of [true, false]) {
      it(`${name}, ${dearFirst ? "dearer first" : "cheaper first"}: nothing is held`, () => {
        const data = twoStreams(who, dear, cheap, dearFirst);
        const cards = detect(data);
        expect(cards.length).toBeGreaterThan(0);
        expect(held(data, cards)).toEqual([]);
      });
    }
  }

  it("a price rise on the dearer of two keeps its price-rise card and its review card", () => {
    // The dearer stream's own charges ($10.99 four times, then $13.99); the cheaper stream is $2.99.
    const ids = ["1a", "1b", "1c", "1d", "1e"];
    const rose = tx_(ids, [1_099, 1_099, 1_099, 1_099, 1_399]);
    const data = input({
      transactions: rose,
      recurringStreams: [
        { ...stream("1", CARD.id, APPLE, 1_399), transactionIds: ids },
        stream("2", CHECKING.id, APPLE, 299),
      ],
    });
    const cards = detect(data);
    expect(cards.map((c) => c.type)).toEqual(
      expect.arrayContaining(["price_increase", "subscription_review"]),
    );
    expect(held(data, cards)).toEqual([]);
  });

  it("still holds a card that costs more than its own plan does", () => {
    const data = twoStreams(SPOTIFY, 1_699, 599);
    const [card] = detect(data).filter((c) => c.type === "subscription_review");
    const inflated = { ...card!, annualSavingsCents: card!.annualSavingsCents! * 5 };
    expect(held(data, [inflated])).toHaveLength(1);
  });
});
