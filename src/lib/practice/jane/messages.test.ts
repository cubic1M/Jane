import { describe, expect, it } from "vitest";
import { CALL_DISCLOSURE } from "@/config/negotiation";
import { checkGuardrails } from "@/lib/guardrails";
import { FACTS } from "../rule-fixtures";
import {
  accountMessage,
  acceptMessage,
  allowedFigures,
  callLines,
  figuresIn,
  hasEvidence,
  identityMessage,
  pushBackMessage,
  requestMessage,
  unsupportedFigures,
} from "./messages";
import type { Offer } from "./offer";

const offer: Offer = {
  monthlyCents: 8799,
  months: 12,
  contractMonths: 24,
  serviceChange: "none",
  creditCents: 0,
  feesRemoved: [],
  leaving: false,
};

describe("what Jane writes", () => {
  it("signs for the business and never says it is an AI assistant unless it is asked", () => {
    const ordinary = [
      requestMessage(FACTS).body,
      pushBackMessage("evidence", FACTS, null).body,
      pushBackMessage("no_contract", FACTS, offer).body,
      pushBackMessage("lower", FACTS, offer).body,
      pushBackMessage("service", FACTS, offer).body,
      acceptMessage(FACTS, offer).body,
      accountMessage(FACTS).body,
    ];
    for (const body of ordinary) {
      expect(body).toContain("Jane, on behalf of Springfield Dental");
      expect(body).not.toMatch(/AI assistant/i);
      expect(body).not.toMatch(/\bI am a (person|human)\b/i);
    }
  });

  it("says what it is when it is asked, with the owner's permission", () => {
    expect(identityMessage(FACTS).body).toContain("I am an AI assistant");
    expect(identityMessage(FACTS).body).toContain("with the owner's permission");
  });

  it("opens a call by saying it is an AI calling for the business with permission", () => {
    const lines = callLines(FACTS, true);
    expect(lines[0]).toContain(CALL_DISCLOSURE);
    expect(lines[0]).toContain("Springfield Dental");
  });

  it("writes only figures from the bill or the vendor's own offer", () => {
    const allowed = allowedFigures(FACTS, [offer]);
    for (const text of [
      requestMessage(FACTS).body,
      pushBackMessage("evidence", FACTS, null).body,
      pushBackMessage("no_contract", FACTS, offer).body,
      pushBackMessage("lower", FACTS, offer).body,
      acceptMessage(FACTS, offer).body,
      callLines(FACTS, true).join(" "),
    ]) {
      expect(unsupportedFigures(text, allowed)).toEqual([]);
    }
    expect(unsupportedFigures("I will pay $50.00", allowed)).toEqual([5000]);
  });

  it("never says a price was lowered", () => {
    for (const text of [
      acceptMessage(FACTS, offer).body,
      pushBackMessage("lower", FACTS, offer).body,
    ]) {
      expect(text).not.toMatch(/\b(lowered|reduced|saved|saving)\b/i);
    }
  });

  it("gives only the last four of the account and the address as printed, never a secret", () => {
    const body = accountMessage(FACTS).body;
    expect(body).toContain("4821");
    expect(body).toContain("12 Main Street, Springfield");
    expect(body).not.toMatch(/\b(pin|passcode|password|ssn|tax id|routing)\b/i);
  });

  it("says in true words what it can't give, rather than half an answer", () => {
    const none = { ...FACTS, serviceAddress: null };
    expect(accountMessage(none).body).toContain("The account number ends in 4821.");
    expect(accountMessage(none).body).toContain("doesn't print a service address");
    const nothing = { ...FACTS, serviceAddress: null, accountLast4: null };
    expect(accountMessage(nothing).body).toContain("doesn't print the account number");
    expect(accountMessage(nothing).body).not.toMatch(/ends in/);
  });

  it("says the contract when it accepts one", () => {
    expect(acceptMessage(FACTS, offer).body).toContain("24-month agreement");
  });

  it("passes the message checks, every kind, the call too", () => {
    const allowed = [...allowedFigures(FACTS, [offer])];
    const bare = { ...FACTS, promoEndedCents: null, priceBeforeCents: null, paperFeeCents: null };
    for (const text of [
      requestMessage(FACTS),
      pushBackMessage("evidence", FACTS, null),
      pushBackMessage("no_contract", FACTS, offer),
      pushBackMessage("lower", FACTS, offer),
      pushBackMessage("service", FACTS, offer),
      acceptMessage(FACTS, offer),
      accountMessage(FACTS),
      identityMessage(FACTS),
    ].map((w) => `${w.subject}\n${w.body}`)) {
      expect(checkGuardrails(text, allowed), text).toEqual({ ok: true });
    }
    for (const f of [FACTS, bare]) {
      const text = `Call: ${f.vendorName}\n${callLines(f, hasEvidence(f)).join("\n")}`;
      expect(checkGuardrails(text, allowed), text).toEqual({ ok: true });
    }
  });

  it("knows when the bill has nothing to lean on", () => {
    expect(hasEvidence(FACTS)).toBe(true);
    expect(
      hasEvidence({ ...FACTS, promoEndedCents: null, priceBeforeCents: null, paperFeeCents: null }),
    ).toBe(false);
  });

  it("reads figures", () => {
    expect(figuresIn("$1,234.50 and $2 and $0.05")).toEqual([123450, 200, 5]);
  });
});
