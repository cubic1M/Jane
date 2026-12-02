import { describe, expect, it } from "vitest";
import { ACTION_FOR_FINDING, isFeeRequest } from "@/lib/cards";
import { expectedWhy } from "@/lib/outcomes";

// "Is this a request to the bank to review fees" is ONE test (isFeeRequest): the fee refund watch
// (markDiyDone) and saved-to-date's leaving out the yearly figure both use it, so they cannot disagree.

describe("a bank-fee request", () => {
  it("is exactly the bank-fees finding: no other finding type maps to the fee request action", () => {
    const requests = Object.entries(ACTION_FOR_FINDING)
      .filter(([, action]) => isFeeRequest(action))
      .map(([type]) => type);
    expect(requests).toEqual(["bank_fees"]);
  });

  it("is not any other action, nor a missing one", () => {
    expect(isFeeRequest("cancel_subscription")).toBe(false);
    expect(isFeeRequest(undefined)).toBe(false);
    expect(isFeeRequest(null)).toBe(false);
  });
});

describe("the words for a request sent that is not counted yet", () => {
  it("say it counts only if the bank credits it, never 'once your transactions show it'", () => {
    const said = expectedWhy({
      key: "finding:f1:refund",
      status: "open",
      actedOn: "2026-12-02",
      markedDone: true,
      checkWords: "we'll watch for it until Jan 31",
    });
    expect(said).toBe(
      "You marked the request sent on 2026-12-02. It counts only if the bank credits it; we'll watch for it until Jan 31.",
    );
    expect(said).not.toMatch(/once your transactions show it/);
  });
});
