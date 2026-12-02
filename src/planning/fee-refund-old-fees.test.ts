import { describe, expect, it } from "vitest";
import { WATCH_DAYS } from "@/config/outcomes";
import { CHECKING, input, tx } from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import type { Watch } from "@/detectors/contract";
import { addDays } from "@/detection/units";
import { listedFees } from "@/lib/prefill/load/bank";
import { allocateFeeCredits } from "@/planning/bank-fees";
import {
  checkHeld,
  feeRefundCredits,
  verifyWatch,
  type Coverage,
  type OutcomeTx,
} from "@/planning/outcomes";

// The fee refund watch for fees OLDER than the fee rules' own 45 days: a refund request lists the last
// year's fees, so the time rule for a LISTED fee is anchored on the day the message was sent (a credit on
// or after it, inside WATCH_DAYS.fee_refund, may be set against it whatever its age). Everything else is
// the fee rules' (same account, kind, an amount that fits, one credit to one fee), and a credit those
// rules give to an unlisted fee (inside 45 days of it) is never counted. Seeded people: the detector's
// own finding, the fees the loader lists, the watch "I sent it" keeps.

const SENT = "2026-12-02";
const feeOn = (daysBefore: number, over: Partial<Parameters<typeof tx>[0]> = {}) =>
  tx({
    date: addDays(SENT, -daysBefore),
    accountId: CHECKING.id,
    amountCents: 3400,
    description: "OVERDRAFT FEE",
    pfcPrimary: "BANK_FEES",
    pfcDetailed: "BANK_FEES_OVERDRAFT_FEES",
    ...over,
  });
const asTx = (t: ReturnType<typeof tx>): OutcomeTx => ({
  id: t.id,
  date: t.date,
  amountCents: t.amountCents,
  description: t.description,
  pfc: t.pfcDetailed,
  accountId: t.accountId,
});
let n = 0;
const credit = (date: string, cents = 3400, over: Partial<OutcomeTx> = {}): OutcomeTx => ({
  id: `old-credit-${(n += 1)}`,
  date,
  amountCents: -cents,
  description: "OVERDRAFT FEE REFUND",
  pfc: null,
  accountId: CHECKING.id,
  ...over,
});

// A person with fees `daysBefore` the sent day, the finding the detector makes, and the watch for the fees
// the sheet lists.
function person(...daysBefore: number[]) {
  const fees = daysBefore.map((d) => feeOn(d));
  const finding = detect(input({ asOf: SENT, transactions: fees })).find(
    (c) => c.type === "bank_fees",
  )!;
  const listed = listedFees({ type: "bank_fees", evidence: finding.evidence })!;
  const watch = {
    kind: "fee_refund",
    accountId: listed.accountId,
    feeTxIds: listed.feeTxIds,
  } as Extract<Watch, { kind: "fee_refund" }>;
  return { watch, txs: fees.map(asTx), expected: listed.totalCents };
}
const covered = (day: string): Coverage => ({ [CHECKING.id]: day });
const verify = (p: ReturnType<typeof person>, txs: OutcomeTx[], asOf: string) =>
  verifyWatch(
    p.watch,
    { startedOn: SENT, asOf, expectedCents: p.expected, coveredThrough: covered(asOf) },
    txs,
  );

describe("a listed fee older than the fee rules' 45 days", () => {
  for (const age of [60, 120, 300]) {
    it(`${age} days old, a credit 3 days after sending: matched, counted to the cent, once`, () => {
      const p = person(age, age + 20);
      const txs = [...p.txs, credit(addDays(SENT, 3))];
      // On main's own rules the credit is nobody's (the old fee is out of reach): it is the watch's alone.
      const back = feeRefundCredits(p.watch, txs, SENT);
      expect(back.map((c) => c.cents)).toEqual([3400]);
      const result = verify(p, txs, addDays(SENT, 6));
      expect(result).toMatchObject({ cents: 3400, yearly: false });
      // The same rows again: still once.
      expect(feeRefundCredits(p.watch, [...txs], SENT)).toEqual(back);
      expect(verify(p, [...txs], addDays(SENT, 7))).toMatchObject({ cents: 3400 });
    });

    it(`${age} days old, the same credit BEFORE the sent day: not counted`, () => {
      const p = person(age, age + 20);
      const txs = [...p.txs, credit(addDays(SENT, -1))];
      expect(feeRefundCredits(p.watch, txs, SENT)).toEqual([]);
      expect(verify(p, txs, addDays(SENT, 6)).status).toBe("waiting");
    });
  }

  it("a credit after the watch window is not counted", () => {
    const p = person(120, 2);
    const late = addDays(SENT, WATCH_DAYS.fee_refund + 1);
    expect(feeRefundCredits(p.watch, [...p.txs, credit(late)], SENT)).toEqual([]);
  });

  it("the other fee rules still hold: an interest reversal, an ATM rebate, a big ACH 'fee' credit, another account", () => {
    const p = person(120, 2);
    const day = addDays(SENT, 3);
    for (const c of [
      credit(day, 3400, { description: "INTEREST CHARGE REVERSAL" }),
      credit(day, 3400, { description: "ATM FEE REBATE", pfc: "BANK_FEES_ATM_FEES" }),
      credit(day, 40_000, { description: "ACH CREDIT SPEAKING FEE" }),
      credit(day, 3400, { accountId: "acct_other" }),
    ]) {
      expect(feeRefundCredits(p.watch, [...p.txs, c], SENT), c.description).toEqual([]);
    }
  });

  it("main's own netting is untouched: the plain allocation still stops at 45 days", () => {
    const p = person(120, 2);
    const oldOnly = person(120, 140);
    const rows = allocateFeeCredits([...oldOnly.txs, credit(addDays(SENT, 3))]);
    expect(rows.every((r) => r.credits.length === 0)).toBe(true);
  });
});

describe("a credit that fits an old listed fee and a newer fee the message did not list", () => {
  // The decision: by the rules on main the credit belongs to the newer fee (it is inside its 45 days; the
  // old fee is out of reach). A credit those rules give to an unlisted fee is never counted for the
  // request, so the watch does not claim it; with no newer fee it would be the old fee's.
  it("is the unlisted fee's, and is not counted", () => {
    const both = person(120, 10);
    const oldOnly = { ...both.watch, feeTxIds: [both.watch.feeTxIds[0]] };
    const old = both.txs.find((t) => t.id === oldOnly.feeTxIds[0])!;
    expect(old.date).toBe(addDays(SENT, -120));
    const txs = [...both.txs, credit(addDays(SENT, 3))];
    expect(feeRefundCredits(oldOnly, txs, SENT)).toEqual([]);
    // With the newer fee not there, the same credit is the old fee's, counted.
    const alone = [old, credit(addDays(SENT, 3))];
    expect(feeRefundCredits(oldOnly, alone, SENT).map((c) => c.cents)).toEqual([3400]);
  });

  it("and when BOTH are listed, the credit is counted once, against the oldest fee that can take it", () => {
    const both = person(120, 10);
    const back = feeRefundCredits(both.watch, [...both.txs, credit(addDays(SENT, 3))], SENT);
    expect(back).toHaveLength(1);
    expect(back[0].cents).toBe(3400);
  });
});

describe("Held checks that the credit is still there", () => {
  const p = person(120, 2);
  const held = (txs: OutcomeTx[], confirmedCents: number) =>
    checkHeld(
      p.watch,
      {
        startedOn: SENT,
        verifiedOn: addDays(SENT, 5),
        asOf: addDays(SENT, 120),
        confirmedCents,
        coveredThrough: covered(addDays(SENT, 120)),
      },
      txs,
    );
  it("held when the credit is still in the statements", () => {
    expect(held([...p.txs, credit(addDays(SENT, 3))], 3400).status).toBe("held");
  });
  it("lapsed, with what the statements show now, when the credit is gone", () => {
    const result = held(p.txs, 3400);
    expect(result.status).toBe("lapsed");
    expect(result.status === "lapsed" && result.proof).toBe(
      "The credit is no longer in your statements: they show $0.00 set against these fees, where $34.00 was counted.",
    );
  });
  it("lapsed when the bank took it back (the credit and a reversal line)", () => {
    // A credit later reversed: the credit line is gone from the statements and a fee line stands in its place.
    const reversed = [...p.txs, feeOn(-100).id ? asTx(feeOn(-100)) : p.txs[0]];
    expect(held(reversed, 3400).status).toBe("lapsed");
  });
});
