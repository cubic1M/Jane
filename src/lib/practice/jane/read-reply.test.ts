import { describe, expect, it } from "vitest";
import { readDeskReply } from "./read-reply";
import { tierOf, type Reading } from "./offer";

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

  it("reads any contract-like wording without a plain 'no new contract' as a contract", () => {
    const wordings = [
      "This needs a new two-year agreement.",
      "It comes with a 12-month commitment.",
      "That is on an annual contract.",
      "A 24 months contract applies.",
      "There is a term of 24 months.",
      "You would need to sign a lock-in.",
      "It requires a three year agreement.",
      "A commitment applies.",
    ];
    for (const wording of wordings) {
      const offer = offerOf(`We can take $10.00 off your monthly price. ${wording}`);
      expect(tierOf(offer, 9799), wording).toBe("B");
    }
    expect(
      offerOf("We can take $10.00 off your monthly price. A two-year agreement.").contractMonths,
    ).toBe(24);
    expect(
      offerOf("We can take $10.00 off your monthly price. A commitment applies."),
    ).toMatchObject({
      contractMonths: 0,
      contractUnknown: true,
    });
  });

  it("keeps a plain 'no new contract' as no contract, and a positive one beside it as a contract", () => {
    expect(
      tierOf(offerOf("We can take $10.00 off your monthly price, with no new contract."), 9799),
    ).toBe("A");
    expect(
      tierOf(
        offerOf(
          "We can take $10.00 off your monthly price. There is no new contract on the plan, but a two-year agreement on the equipment.",
        ),
        9799,
      ),
    ).toBe("B");
  });

  it("reads a no that has a price in it as unclear, not an offer", () => {
    expect(read("We can't lower it; you will stay at $97.99 per month.").kind).toBe("unclear");
    expect(read("Unfortunately we are unable to take $10.00 off your monthly price.").kind).toBe(
      "unclear",
    );
  });

  it("takes a dollar figure as a price only beside month words", () => {
    expect(read("We can take $10.00 off.").kind).toBe("unclear");
    expect(read("The fee is $10.00 off for a year.").kind).toBe("unclear");
    expect(read("We can take $10.00 off your monthly price.").kind).toBe("offer");
  });

  it("notes when a vendor says it is the best or final", () => {
    expect(
      offerOf("We can take $10.00 off your monthly price. That is the best we can do.").final,
    ).toBe(true);
    expect(offerOf("We can take $10.00 off your monthly price.").final).toBeUndefined();
  });

  it("only reads the start of a very long reply", () => {
    expect(read(`${"x ".repeat(5000)}We can take $10.00 off your monthly price.`).kind).toBe(
      "unclear",
    );
  });
});

describe("property: a contract-like word never reads as tier A", () => {
  let seed = 7;
  const pick = <T>(items: readonly T[]): T => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return items[seed % items.length]!;
  };
  const prices = [
    "We can take $10.00 off your monthly price.",
    "We will return your monthly price to $87.99.",
    "We can offer $79.99 per month.",
    "Your price drops to $65.00 a month.",
  ];
  const contracts = [
    "This needs a new two-year agreement.",
    "It comes with a 12-month commitment.",
    "On an annual contract.",
    "A 24 months contract applies.",
    "Subject to a term of 24 months.",
    "You would sign a lock-in.",
    "A three year agreement is required.",
    "A new commitment applies.",
    "Includes a multi-year contract.",
    "This is a yearly term.",
  ];
  const tails = [
    "",
    " That is the best we can do.",
    " Ticket 4.",
    " We have also removed the paper bill fee of $2.99.",
  ];

  it("over generated vendor sentences", () => {
    for (let i = 0; i < 3000; i++) {
      const parts = [pick(prices), pick(contracts), pick(tails)];
      // The contract may come first or last.
      const text = (i % 2 ? parts : [parts[1]!, parts[0]!, parts[2]!]).join(" ");
      const r = readDeskReply(text, { currentCents: 9799 });
      if (r.kind === "offer") expect(tierOf(r.offer, 9799), text).not.toBe("A");
    }
  });
});
