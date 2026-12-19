import { describe, expect, it } from "vitest";
import { checkGuardrails, type GuardrailProfile } from "@/lib/guardrails";
import { janeCashClaims } from "@/lib/jane-agent/jane-cash-claims";
import {
  JANE_CASH_FROM,
  JANE_CASH_JOIN_FAILED,
  JANE_CASH_JOIN_LABEL,
  JANE_CASH_JOINED,
  JANE_CASH_NOTE,
  isJaneCashFrom,
} from "./jane-cash";

// The Jane Cash waitlist's own words (spec step 298): the button, the note and the joined line.
// Jane Cash doesn't exist yet, so they promise no rate, date or outcome, and name none of the
// things a money account would be sold on.

const WORDS = { JANE_CASH_JOIN_LABEL, JANE_CASH_NOTE, JANE_CASH_JOINED };
const PROFILES: GuardrailProfile[] = ["standard", "demo_advice"];

// What the step says the waitlist's words never have.
const NEVER: [string, RegExp][] = [
  ["a digit", /\d/],
  ["%", /%/],
  ["APY", /\bAPY\b/i],
  ["$", /\$/],
  ["earn", /\bearn/i],
  ["interest", /\binterest/i],
  ["bank", /\bbank/i],
  ["insured", /\binsured\b/i],
  ["FDIC", /\bFDIC\b/i],
  ["savings account", /\bsavings accounts?\b/i],
  ["move your cash", /\bmove your cash\b/i],
];

describe("the Jane Cash waitlist's words", () => {
  it.each(Object.entries(WORDS))("%s passes the guardrails in both profiles", (_name, text) => {
    for (const profile of PROFILES) {
      expect(checkGuardrails(text, [], undefined, profile), profile).toEqual({ ok: true });
    }
  });

  it.each(Object.entries(WORDS))("%s gives no rate, figure or selling point", (_name, text) => {
    const found = NEVER.filter(([, pattern]) => pattern.test(text)).map(([what]) => what);
    expect(found).toEqual([]);
  });

  // The end-to-end crawl's dead-end words (UNAVAILABLE in e2e/crawl.ts, which loads Playwright, so
  // copied here): why the words say "isn't open yet", not "isn't available yet".
  it.each(Object.entries(WORDS))("%s doesn't read as a dead end", (_name, text) => {
    expect(text).not.toMatch(
      /\b(not available|isn['’]t available|only available|unavailable|coming soon|demo advice mode|demo only|only (in|on|with) (the )?demo|isn['’]t set up yet|not set up yet|not supported yet)\b/i,
    );
  });

  // Why the step says "can't promise": the guardrails read "promises no rate" as a promised outcome.
  it.each(PROFILES)(
    "'promises no rate' is blocked in %s, and 'can't promise a rate' isn't",
    (profile) => {
      const blocked = checkGuardrails("Jane Cash promises no rate.", [], undefined, profile);
      expect(blocked).toEqual({
        ok: false,
        issues: expect.arrayContaining(["guaranteed_outcome"]),
      });
      expect(checkGuardrails("Jane Cash can't promise a rate.", [], undefined, profile)).toEqual({
        ok: true,
      });
    },
  );

  // The guardrails let "Jane Cash will pay 4.00% APY" through (they read no promise in "will pay"):
  // the chat's answer check is what stops it (src/lib/jane-agent/jane-cash-claims.ts).
  it("the chat's answer check catches a rate the guardrails let through", () => {
    for (const profile of PROFILES) {
      expect(checkGuardrails("Jane Cash will pay 4.00% APY", [], undefined, profile)).toEqual({
        ok: true,
      });
    }
    expect(janeCashClaims("Jane Cash will pay 4.00% APY").map((c) => c.sentence)).toEqual([
      "Jane Cash will pay 4.00% APY",
    ]);
  });

  it("names Jane Cash in every line, so none can be read as another product", () => {
    for (const text of Object.values(WORDS)) expect(text).toContain("Jane Cash");
  });

  // The line a join that didn't go through shows (src/components/jane-cash-join.tsx) is the house's,
  // kept here with the rest, so it obeys the same words rule (it names no product, so it isn't in
  // WORDS).
  it("says a join that didn't go through with no rate, figure or selling point", () => {
    for (const profile of PROFILES) {
      expect(checkGuardrails(JANE_CASH_JOIN_FAILED, [], undefined, profile), profile).toEqual({
        ok: true,
      });
    }
    expect(NEVER.filter(([, pattern]) => pattern.test(JANE_CASH_JOIN_FAILED))).toEqual([]);
  });
});

describe("where a join can come from", () => {
  it("is the card, the plan item or the box on /report, and never the chat", () => {
    expect(JANE_CASH_FROM).toEqual(["card", "plan", "report"]);
    for (const from of JANE_CASH_FROM) expect(isJaneCashFrom(from)).toBe(true);
    for (const other of ["chat", "dock", "email", "home", "", null, undefined, ["card"], 1]) {
      expect(isJaneCashFrom(other)).toBe(false);
    }
  });
});
