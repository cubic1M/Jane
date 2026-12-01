import { describe, expect, it } from "vitest";
import { DETECTORS } from "@/detectors";
import { bankFeesOf } from "@/detectors/bank-fees-of";
import { buildProfile } from "@/profile/build";
import { FEE_PEOPLE } from "./__fixtures__/fee-cadence-traps";

// Walker 12-01, flag 1 (#2470): a late fee given back still read as paid on a statement person, and a
// credit of the wrong date or account cancelled an unpaid fee. Each person is a case that stays: the late-fee
// card says what is owed, and the bank-fees card and the fee list say the same.

const lateFees = DETECTORS.find((d) => d.capability === "cost" && d.topic === "late_fees")!;

describe("a late fee given back is not a fee paid, and only its own credit gives it back", () => {
  for (const p of FEE_PEOPLE) {
    it(`${p.name}, ${p.source}: ${p.owed ? `$${p.owed.cents / 100} in ${p.owed.count}` : "no card"}`, () => {
      const data = p.data();
      const card = lateFees.detect({ profile: buildProfile(data), data, advice: false });
      if (p.owed === null) {
        expect(card, p.why).toBeNull();
      } else {
        expect(card?.worthCents, p.why).toBe(p.owed.cents);
        expect(card?.short).toBe(
          `You paid $${(p.owed.cents / 100).toFixed(2)} in ${p.owed.count} late ${p.owed.count === 1 ? "fee" : "fees"}.`,
        );
      }
      // The fee list the bank-fees card opens counts the same dollars.
      expect(bankFeesOf(data)?.seenCents ?? 0, "the fee list").toBe(p.owed?.cents ?? 0);
    });
  }
});
