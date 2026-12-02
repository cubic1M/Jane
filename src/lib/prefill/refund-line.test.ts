import { describe, expect, it } from "vitest";
import { WATCH_DAYS } from "@/config/outcomes";
import { refundLine, refundRule } from "@/lib/prefill/refund-line";
import { tellsThemToAct } from "@/lib/real-account-text";
import type { FeeCreditBack } from "@/planning/outcomes";

// The words the fee sheet's sent line says, as facts: which fee came back and when, then (and only then)
// the amount, or that none has, and until when it is looked for. Never a promise, never "worked".

const back = (over: Partial<FeeCreditBack> = {}): FeeCreditBack => ({
  creditId: "c1",
  creditDate: "2026-12-04",
  cents: 3400,
  feeId: "f1",
  feeDate: "2026-11-20",
  feeCents: 3400,
  feePfc: "BANK_FEES_OVERDRAFT_FEES",
  ...over,
});
const about = {
  sentOn: "2026-12-02",
  today: "2026-12-06",
  expectedCents: 10_200,
  coveredTo: "2026-12-05",
};

describe("the sent line", () => {
  it("a credit: which fee, when, and then the amount, to the cent, against what the message listed", () => {
    expect(refundLine([back()], about)).toBe(
      "$34.00 came back on Dec 4, 2026, set against the overdraft fee of $34.00 from Nov 20, 2026. In all $34.00 of the $102.00 the message listed.",
    );
  });

  it("several credits add up, and more than three are counted, not all listed", () => {
    const four = [1, 2, 3, 4].map((n) =>
      back({ creditId: `c${n}`, creditDate: `2026-12-0${n + 2}`, cents: 1000 }),
    );
    const said = refundLine(four, about);
    expect(said).toContain("In all $40.00 of the $102.00");
    expect(said).toContain("1 more credit came too.");
  });

  it("none yet: says so, and until when it looks", () => {
    expect(refundLine([], about)).toBe(
      "No credit set against these fees has appeared on this account since Dec 2, 2026; credits are looked for until Jan 31, 2027. Your statements reach Dec 5, 2026.",
    );
  });

  it("the window over: says none appeared in the days after, with how far the statements reach", () => {
    const over = { ...about, today: "2027-02-10", coveredTo: "2027-02-09" };
    expect(refundLine([], over)).toBe(
      `No credit set against these fees appeared in the ${WATCH_DAYS.fee_refund} days after Dec 2, 2026.`,
    );
    expect(refundLine([], { ...over, coveredTo: "2027-01-10" })).toContain("short of that");
  });

  it("states the rule from config, and no line promises, says it worked, or tells the person to act", () => {
    expect(refundRule("2026-12-02")).toContain(`within ${WATCH_DAYS.fee_refund} days of it`);
    expect(refundRule("2026-12-02")).toContain("How old a listed fee is does not matter");
    const texts = [
      refundLine([back()], about),
      refundLine([], about),
      refundLine([], { ...about, today: "2027-02-10" }),
      refundRule("2026-12-02"),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(
        /\b(?:Jane will|we will|we'll|worked|confirmed|success|should|need to)\b/i,
      );
      expect(tellsThemToAct(text), text).toBe(false);
    }
  });
});
