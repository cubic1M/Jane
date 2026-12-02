import { describe, expect, it } from "vitest";
import { CONFIRMED_SHARE, WATCH_DAYS } from "@/config/outcomes";
import { CHECKING, SAVINGS, input, tx } from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import type { Watch } from "@/detectors/contract";
import { listedFees } from "@/lib/prefill/load/bank";
import { addDays } from "@/detection/units";
import {
  asWatch,
  checkHeld,
  checksOn,
  feeRefundCredits,
  outcomeYearly,
  verifyWatch,
  type Coverage,
  type OutcomeTx,
} from "@/planning/outcomes";

// The fee refund watch, from the detector's and the loader's own output: a seeded person with three
// $34.00 overdraft fees, the bank-fees finding the detector makes from them, the fees the sheet lists
// (listedFees) and the watch "I sent it" keeps. What a credit is set against is the fee rules' own
// (src/planning/fee-credits.ts); nothing here re-derives it.

const fee = (date: string) =>
  tx({
    date,
    accountId: CHECKING.id,
    amountCents: 3400,
    description: "OVERDRAFT FEE",
    pfcPrimary: "BANK_FEES",
    pfcDetailed: "BANK_FEES_OVERDRAFT_FEES",
  });
const person = input({ transactions: [fee("2026-09-20"), fee("2026-10-01"), fee("2026-10-10")] });
const finding = detect(person).find((c) => c.type === "bank_fees")!;
const listed = listedFees({ type: "bank_fees", evidence: finding.evidence })!;
const watch = {
  kind: "fee_refund",
  accountId: listed.accountId,
  feeTxIds: listed.feeTxIds,
} as Extract<Watch, { kind: "fee_refund" }>;
const EXPECTED = listed.totalCents;

const fees: OutcomeTx[] = person.transactions.map((t) => ({
  id: t.id,
  date: t.date,
  amountCents: t.amountCents,
  description: t.description,
  pfc: t.pfcDetailed,
  accountId: t.accountId,
}));
let n = 0;
const credit = (date: string, cents: number, over: Partial<OutcomeTx> = {}): OutcomeTx => ({
  id: `credit-${(n += 1)}`,
  date,
  amountCents: -cents,
  description: "OVERDRAFT FEE REFUND",
  pfc: null,
  accountId: CHECKING.id,
  ...over,
});
const SENT = "2026-10-16";
const covered = (day: string): Coverage => ({ [CHECKING.id]: day });
const check = (txs: OutcomeTx[], asOf: string, sentOn = SENT) =>
  verifyWatch(
    watch,
    { startedOn: sentOn, asOf, expectedCents: EXPECTED, coveredThrough: covered(asOf) },
    txs,
  );

describe("the watch the sheet's message leaves", () => {
  it("is made of the fees the sheet lists, by their ids, and the message's own total", () => {
    expect(listed.feeTxIds).toHaveLength(3);
    expect(listed.totalCents).toBe(10_200);
    expect(watch.accountId).toBe(CHECKING.id);
  });

  it("keeps no fee text, bank name or account number", () => {
    expect(JSON.stringify(watch)).not.toMatch(/OVERDRAFT|mask|4821/i);
  });
});

describe("what comes back, to the cent, and only then", () => {
  it("nothing yet: waiting, for the whole window", () => {
    expect(check(fees, "2026-10-20").status).toBe("waiting");
    expect(check(fees, addDays(SENT, WATCH_DAYS.fee_refund)).status).toBe("waiting");
  });

  it("the window over with the statements reaching its end: not seen, said as a fact", () => {
    const asOf = addDays(SENT, WATCH_DAYS.fee_refund + 1);
    const result = check(fees, asOf);
    expect(result.status).toBe("not_seen");
    expect(result.status === "not_seen" && result.proof).toBe(
      "No credit set against these fees came back.",
    );
  });

  it("the window over but the statements stop short: it says no statement reaches the end, not 'no credit'", () => {
    const asOf = addDays(SENT, WATCH_DAYS.fee_refund + 10);
    const result = verifyWatch(
      watch,
      { startedOn: SENT, asOf, expectedCents: EXPECTED, coveredThrough: covered("2026-11-20") },
      fees,
    );
    expect(result.status).toBe("not_seen");
    expect(result.status === "not_seen" && result.proof).toMatch(/^No statement reaching /);
  });

  it("one $34.00 credit: partial, 3400 (not the yearly figure, not the total)", () => {
    const result = check([...fees, credit("2026-10-20", 3400)], "2026-10-25");
    expect(result).toMatchObject({ status: "partial", cents: 3400, yearly: false });
    // The hand example: 3400 of 10200 is a third, under the confirmed share.
    expect(3400 / EXPECTED).toBeLessThan(CONFIRMED_SHARE);
  });

  it("two credits: 6800, still partial; all three: 10200, confirmed", () => {
    const two = check(
      [...fees, credit("2026-10-20", 3400), credit("2026-10-21", 3400)],
      "2026-10-25",
    );
    expect(two).toMatchObject({ status: "partial", cents: 6800 });
    const three = check(
      [...fees, credit("2026-10-20", 3400), credit("2026-10-21", 3400), credit("2026-10-22", 3400)],
      "2026-10-25",
    );
    expect(three).toMatchObject({ status: "confirmed", cents: 10_200 });
  });

  it("names the fee each credit is set against, and counts a credit once", () => {
    const txs = [...fees, credit("2026-10-20", 3400)];
    const back = feeRefundCredits(watch, txs, SENT);
    expect(back).toHaveLength(1);
    expect(watch.feeTxIds).toContain(back[0].feeId);
    expect(back[0]).toMatchObject({ cents: 3400, feeCents: 3400 });
    // The same rows again change nothing: one credit, one count.
    expect(feeRefundCredits(watch, [...txs], SENT)).toEqual(back);
  });

  it("a credit larger than one fee counts only the part set against the listed fees", () => {
    const result = check([...fees, credit("2026-10-20", 5000)], "2026-10-25");
    expect(result.status === "partial" && result.cents).toBe(5000);
    // One a third as large again as all three: nothing past what the fees were is counted.
    const big = check([...fees, credit("2026-10-20", 10_200)], "2026-10-25");
    expect(big.status).toBe("confirmed");
    expect(big.status === "confirmed" ? big.cents : 0).toBeLessThanOrEqual(10_200);
  });
});

describe("what does not count", () => {
  const notCounted = (label: string, txs: OutcomeTx[]) =>
    it(label, () => {
      expect(feeRefundCredits(watch, [...fees, ...txs], SENT)).toEqual([]);
      expect(check([...fees, ...txs], "2026-10-25").status).toBe("waiting");
    });
  notCounted("a credit dated before the day it was sent", [credit("2026-10-14", 3400)]);
  notCounted("a credit on another account at the same bank", [
    credit("2026-10-20", 3400, { accountId: SAVINGS.id }),
  ]);
  notCounted("a large ACH credit worded as someone's fee", [
    credit("2026-10-20", 40_000, { description: "ACH CREDIT SPEAKING FEE" }),
  ]);
  notCounted("an interest charge given back", [
    credit("2026-10-20", 3400, { description: "INTEREST CHARGE REVERSAL" }),
  ]);
  notCounted("an ATM fee rebate (another kind of fee)", [
    credit("2026-10-20", 3400, { description: "ATM FEE REBATE", pfc: "BANK_FEES_ATM_FEES" }),
  ]);

  it("the last one for real: the fee rules give it to the oldest fee in reach, so a watch of the newest fee alone sees nothing", () => {
    const newest = { ...watch, feeTxIds: [listed.feeTxIds.at(-1)!] };
    // Oct 20 is in reach of all three and the oldest open fee is Sep 20: the rules set it there.
    expect(feeRefundCredits(newest, [...fees, credit("2026-10-20", 3400)], SENT)).toEqual([]);
  });
});

describe("the person's own day, across month and year ends", () => {
  const days = [
    "2026-10-31",
    "2026-11-01",
    "2026-11-30",
    "2026-12-01",
    "2026-12-31",
    "2027-01-01",
    "2028-02-29",
    "2028-03-01",
  ];
  for (const sent of days) {
    it(`sent on ${sent}: a credit that day counts, the day before does not`, () => {
      // The fees sit 3 days before; credits sit in reach of the third fee only.
      const feeDay = addDays(sent, -3);
      const here = [fee(feeDay)].map((t) => ({
        id: t.id,
        date: t.date,
        amountCents: t.amountCents,
        description: t.description,
        pfc: t.pfcDetailed,
        accountId: t.accountId,
      }));
      const w = { ...watch, feeTxIds: [here[0].id] };
      const asOf = addDays(sent, 10);
      const on = feeRefundCredits(w, [...here, credit(sent, 3400)], sent);
      const before = feeRefundCredits(w, [...here, credit(addDays(sent, -1), 3400)], sent);
      expect(on.map((c) => c.cents)).toEqual([3400]);
      expect(before).toEqual([]);
      expect(asOf > sent).toBe(true);
    });
  }
});

describe("Held, for a refund that is money once", () => {
  const held = (asOf: string, through: string) =>
    checkHeld(
      watch,
      {
        startedOn: SENT,
        verifiedOn: "2026-10-25",
        asOf,
        confirmedCents: 3400,
        coveredThrough: covered(through),
      },
      [...fees, credit("2026-10-20", 3400)],
    );
  it("waits until the statements reach the held day, then holds while the credit is there", () => {
    expect(held("2027-03-01", "2026-12-01").status).toBe("waiting");
    expect(held("2027-03-01", "2027-03-01").status).toBe("held");
  });
});

describe("old rows and the kinds around it", () => {
  it("parse as before, and the new kind parses", () => {
    expect(
      asWatch({
        kind: "charge_stops",
        payees: [{ description: "X", amountCents: 1, perYear: 12 }],
      }),
    ).not.toBeNull();
    expect(
      asWatch({ kind: "refund", payees: [{ description: "X", amountCents: 1 }] }),
    ).not.toBeNull();
    expect(
      asWatch({ kind: "fee_stops", pfcs: ["BANK_FEES_OVERDRAFT_FEES"], monthlyCents: 100 }),
    ).not.toBeNull();
    expect(asWatch(watch)).not.toBeNull();
  });

  it("a fee refund with no fees, no account or non-string ids is not a watch; an unknown kind is null", () => {
    expect(asWatch({ kind: "fee_refund", accountId: "a", feeTxIds: [] })).toBeNull();
    expect(asWatch({ kind: "fee_refund", feeTxIds: ["x"] })).toBeNull();
    expect(asWatch({ kind: "fee_refund", accountId: "a", feeTxIds: [1] })).toBeNull();
    expect(asWatch({ kind: "made_up" })).toBeNull();
  });

  it("is money once, watched until the last day of the window", () => {
    expect(outcomeYearly(watch, true)).toBe(false);
    expect(checksOn(watch, SENT, fees)).toEqual({
      on: addDays(SENT, WATCH_DAYS.fee_refund),
      until: true,
    });
  });
});
