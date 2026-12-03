import { describe, expect, it } from "vitest";
import { decidedLine, sinceRule, sinceShort } from "@/lib/prefill/check-line";
import { tellsThemToAct } from "@/lib/real-account-text";

// Once the nightly check has decided a row, the sheet says what the ROW says, with its day: the same
// words whether it is looked at at 3pm or at 7pm Pacific.

const base = {
  status: "confirmed",
  verifiedOn: "2026-12-13",
  heldOn: null,
  lapsedOn: null,
  proof: "Last charged $24.99 on Nov 5, nothing since, though the next was due Dec 5.",
  heldProof: null,
};
const direct = {
  doneOn: "2026-11-06",
  who: "Planet Fitness",
  via: "direct" as const,
  descriptor: "PLANET FITNESS 0042",
  charge: null,
};

describe("what a decided row says", () => {
  it("verified: none since, checked on its day, with the check's own proof", () => {
    expect(decidedLine(base, direct)).toBe(
      "No charge from Planet Fitness since Nov 6, 2026. Checked on Dec 13, 2026: Last charged $24.99 on Nov 5, nothing since, though the next was due Dec 5.",
    );
  });
  it("says as of when it is true: a charge after the row was decided is shown nowhere until the next check", () => {
    expect(decidedLine(base, { ...direct, today: "2026-12-14" })).toMatch(/ As of Dec 14, 2026\.$/);
  });
  it("held: still none, on the held day", () => {
    expect(decidedLine({ ...base, heldOn: "2027-03-12" }, direct)).toContain(
      "Still none on Mar 12, 2027.",
    );
  });
  it("not seen with the charge that came: the charge, as the row names it", () => {
    expect(
      decidedLine(
        { ...base, status: "not_seen", proof: "Still charged: $9.00 on Dec 14." },
        { ...direct, who: "Netflix", charge: { date: "2026-12-14", amountCents: 900 } },
      ),
    ).toBe("Netflix charged $9.00 again on Dec 14, 2026.");
  });
  it("lapsed: it came back, with the held proof", () => {
    expect(
      decidedLine(
        {
          ...base,
          status: "lapsed",
          lapsedOn: "2027-03-02",
          heldProof: "Charged again: $24.99 on Mar 2.",
        },
        direct,
      ),
    ).toBe("It stopped counting on Mar 2, 2027: Charged again: $24.99 on Mar 2.");
  });
  it("app-store billed: the one line, as the statement shows it, hedged; never 'Apple' as a whole", () => {
    const said = decidedLine(base, { ...direct, via: "apple", descriptor: "APPLE.COM/BILL" });
    expect(said).toContain("on the line your statement shows as “APPLE.COM/BILL”");
    expect(said).toContain("That line bills several things, so it may not be this subscription.");
    expect(said).not.toMatch(/from Apple|Apple charged/);
  });
  it("a partial row of a watch on several payees never reads as a full stop", () => {
    const said = decidedLine({ ...base, status: "partial" }, { ...direct, multi: true });
    expect(said).toMatch(/^Some of these charges stopped and at least one did not/);
    expect(said).not.toMatch(/^No charge from/);
  });
  it("never promises, never says it worked, never tells the person to act", () => {
    for (const text of [
      decidedLine(base, direct),
      decidedLine({ ...base, status: "not_seen" }, direct),
      sinceRule("2026-11-06"),
      sinceShort("2026-11-06"),
    ]) {
      expect(text).not.toMatch(/\b(?:Jane will|we will|we'll|worked|success)\b/i);
      expect(tellsThemToAct(text), text).toBe(false);
    }
  });
});

describe("the rule line", () => {
  it("is one short sentence, and the full rule is a separate, longer text", () => {
    const short = sinceShort("2026-11-06");
    expect(short.split(/(?<=[.])\s/)).toHaveLength(1);
    expect(short.length).toBeLessThan(120);
    expect(sinceRule("2026-11-06").length).toBeGreaterThan(short.length);
  });
});
