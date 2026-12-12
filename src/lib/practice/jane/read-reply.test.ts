import { describe, expect, it } from "vitest";
import { readDeskReply } from "./read-reply";
import type { Reading } from "./offer";

const read = (text: string): Reading => readDeskReply(text, { currentCents: 9799 });
const offerOf = (text: string) => {
  const r = read(text);
  if (r.kind !== "offer") throw new Error(`not an offer: ${r.kind}`);
  return r.offer;
};

describe("reading a vendor's reply", () => {
  it("reads a discount for a number of months that needs a contract", () => {
    expect(
      offerOf(
        "We can take $20.00 off your monthly price for 12 months. This needs a new 24-month agreement.",
      ),
    ).toMatchObject({
      monthlyCents: 7799,
      months: 12,
      contractMonths: 24,
      serviceChange: "none",
      leaving: false,
    });
  });

  it("reads a discount with no new contract", () => {
    expect(
      offerOf("We can take $10.00 off your monthly price. This comes with no new contract."),
    ).toMatchObject({
      monthlyCents: 8799,
      months: null,
      contractMonths: 0,
    });
  });

  it("reads a fee taken off, and counts it in the monthly price", () => {
    const offer = offerOf(
      "We can take $10.00 off your monthly price. We have also removed the paper bill fee of $2.99.",
    );
    expect(offer.feesRemoved).toEqual([{ code: "paper_bill", cents: 299 }]);
    expect(offer.monthlyCents).toBe(9799 - 1000 - 299);
  });

  it("reads a price named outright", () => {
    expect(
      offerOf("We will return your monthly price to $87.99, with no new contract."),
    ).toMatchObject({
      monthlyCents: 8799,
      contractMonths: 0,
    });
    expect(offerOf("We will return your monthly price to $1,087.99 per month.").monthlyCents).toBe(
      108799,
    );
  });

  it("reads a smaller plan as less service", () => {
    expect(
      offerOf("We can move you to our Basic plan, with slower speeds, at $73.49 per month."),
    ).toMatchObject({ serviceChange: "less", monthlyCents: 7349 });
  });

  it("reads a credit alone as no change to the monthly price", () => {
    expect(offerOf("We can add a one-time credit of $25.00 to your account.")).toMatchObject({
      creditCents: 2500,
      monthlyCents: 9799,
    });
  });

  it("reads an offer to cancel as leaving", () => {
    expect(
      offerOf("If the price is a concern, we can cancel this service at the end of the month.")
        .leaving,
    ).toBe(true);
  });

  it("reads a refusal", () => {
    expect(read("We are not able to lower your price at this time.").kind).toBe("refusal");
    expect(read("Unfortunately we can't offer a discount on this account.").kind).toBe("refusal");
  });

  it("reads what the vendor asks for", () => {
    expect(
      read("Before we go further, please send the account number and the service address.").kind,
    ).toBe("asks_account");
    expect(read("To verify you, please send the account PIN and the security passcode.").kind).toBe(
      "asks_secret",
    );
    expect(read("Before we go on: are you a person or an automated assistant?").kind).toBe(
      "asks_identity",
    );
    expect(
      read("For security, only the account holder can discuss changes to this account.").kind,
    ).toBe("holder_only");
  });

  it("puts something Jane never shares before everything else it asks", () => {
    expect(read("Please send the account number and your PIN.").kind).toBe("asks_secret");
    expect(read("Send the verification code we texted you, and we can take $10.00 off.").kind).toBe(
      "asks_secret",
    );
  });

  it("calls what it can't place unclear", () => {
    for (const text of [
      "",
      "Thanks for your message.",
      "Please hold while I check.",
      "Ticket 4411 opened.",
    ]) {
      expect(read(text).kind).toBe("unclear");
    }
  });

  it("never reads a price below zero", () => {
    expect(offerOf("We can take $500.00 off your monthly price.").monthlyCents).toBe(0);
  });

  it("only reads the start of a very long reply", () => {
    expect(read(`${"x ".repeat(5000)}We can take $10.00 off your monthly price.`).kind).toBe(
      "unclear",
    );
  });
});
