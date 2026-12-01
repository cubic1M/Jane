import { describe, expect, it } from "vitest";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { inputFor, SAMPLE_TODAY } from "@/profile/sample";
import { addDays } from "@/lib/dates";
import { DETECTORS } from "./index";

// A late fee given back is not a fee paid, whole or in parts, and the card counts what is left.

const fee = (daysAgo: number, cents: number) => ({
  daysAgo,
  cents,
});

function lateFeeCard(rows: readonly { daysAgo: number; cents: number }[]) {
  const base = inputFor("renter");
  const accountId = base.accounts.find((a) => a.type === "credit")?.id ?? base.accounts[0]!.id;
  const data: ProfileInput = {
    ...base,
    liabilities: [],
    transactions: rows.map((r) => ({
      date: addDays(SAMPLE_TODAY, -r.daysAgo),
      amountCents: r.cents,
      description: "LATE PAYMENT FEE",
      pfc: "BANK_FEES_LATE_FEES",
      accountId,
      merchantName: null,
    })),
  };
  return DETECTORS.find((d) => d.capability === "cost" && d.topic === "late_fees")!.detect({
    profile: buildProfile(data),
    data,
    advice: false,
  });
}

describe("the late-fee card nets what was given back", () => {
  it("counts one fee paid when two were charged and one was refunded whole", () => {
    const card = lateFeeCard([fee(30, 3_900), fee(25, 3_900), fee(20, -3_900)]);
    expect(card?.worthCents).toBe(3_900);
    expect(card?.short).toBe("You paid $39.00 in 1 late fee.");
  });

  it("counts one fee paid when two were charged and one came back in two credits", () => {
    const card = lateFeeCard([fee(30, 3_900), fee(25, 3_900), fee(20, -1_900), fee(19, -2_000)]);
    expect(card?.worthCents).toBe(3_900);
    expect(card?.short).toBe("You paid $39.00 in 1 late fee.");
  });

  it("takes a part credit off what is still paid", () => {
    const card = lateFeeCard([fee(30, 3_900), fee(25, 3_900), fee(20, -1_000)]);
    expect(card?.worthCents).toBe(6_800);
    expect(card?.short).toBe("You paid $68.00 in 2 late fees.");
  });

  it("spreads a part credit over the oldest fee first and keeps both fees", () => {
    // An older $39 fee, a newer $10 fee and $20 back: $19 and $10 are still paid.
    const card = lateFeeCard([fee(30, 3_900), fee(20, 1_000), fee(10, -2_000)]);
    expect(card?.worthCents).toBe(2_900);
    expect(card?.short).toBe("You paid $29.00 in 2 late fees.");
  });

  it("says nothing when everything came back", () => {
    expect(lateFeeCard([fee(25, 3_900), fee(20, -3_900)])).toBeNull();
    expect(lateFeeCard([fee(25, 3_900), fee(20, -1_900), fee(19, -2_000)])).toBeNull();
  });
});
