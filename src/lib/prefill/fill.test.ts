import { describe, expect, it } from "vitest";
import { cancelSubscriptionEmail } from "@/config/prefill/cancel-subscription-email";
import { feeRefundRequest } from "@/config/prefill/fee-refund-request";
import { taxPapersAndAnswers } from "@/config/prefill/tax-papers-and-answers";
import { fill } from "@/lib/prefill/fill";
import { feeContext } from "@/lib/prefill/fee-lines";
import { holds } from "@/lib/prefill/render";
import type { Entry } from "@/lib/prefill/types";
import {
  copied,
  fee,
  harborContext,
  lena,
  marcus,
  priya,
  readerOf,
  told,
} from "@/lib/prefill/__fixtures__/people";

// The filler, as a table: where each value comes from, what is counted, what is dropped.

const blankOf = (sheet: ReturnType<typeof fill>, id: string) =>
  sheet.blanks.find((b) => b.id === id)!;
const message = (sheet: ReturnType<typeof fill>) =>
  sheet.parts.find((p) => p.kind === "message") as {
    kind: string;
    to: string | null;
    subject: string;
    body: string;
  };

describe("fill: where a value comes from", () => {
  it("fills Priya's cancel sheet from what she told Jane, her bank and her account", () => {
    const sheet = fill(cancelSubscriptionEmail, priya());
    expect(blankOf(sheet, "merchant")).toMatchObject({ value: "Streamflix", source: "bank" });
    expect(blankOf(sheet, "last_charge")).toMatchObject({ value: "Nov 3, 2026", source: "bank" });
    expect(blankOf(sheet, "holder")).toMatchObject({ value: "Priya Raman", source: "told" });
    expect(blankOf(sheet, "account_email")).toMatchObject({
      value: "priya@example.com",
      source: "told",
      asOf: "2026-11-14",
    });
    expect(blankOf(sheet, "to")).toMatchObject({ value: null, source: null });
    expect(sheet.counts).toEqual({ filled: 4, total: 5, told: 2, bank: 2 });
    expect(sheet.missing).toEqual([
      {
        blankId: "to",
        question: "If Streamflix's help page lists a support email, paste it here.",
        type: "email",
      },
    ]);
  });

  it("what the person told beats a copy of their account, whatever the order", () => {
    // The merchant's name was copied from the account (held lower); a name they told for themself wins.
    const sheet = fill(
      cancelSubscriptionEmail,
      priya({
        record: readerOf({
          "merchant.account_holder_name": copied("Priya R."),
          "contact.full_name": told("Priya Raman"),
        }),
      }),
    );
    expect(blankOf(sheet, "holder")).toMatchObject({ value: "Priya Raman", source: "told" });
    expect(sheet.accountUsed).toEqual(["account_email"]);
  });

  it("with nothing told, the account's name is shown, labelled, and not counted", () => {
    const sheet = fill(cancelSubscriptionEmail, priya({ record: readerOf({}) }));
    expect(blankOf(sheet, "holder")).toMatchObject({ value: "Priya R.", source: "account" });
    expect(blankOf(sheet, "account_email")).toMatchObject({
      value: "priya.login@example.com",
      source: "account",
    });
    expect(sheet.accountUsed).toEqual(["holder", "account_email"]);
    // merchant and last_charge only (both from the bank).
    expect(sheet.counts).toEqual({ filled: 2, total: 5, told: 0, bank: 2 });
  });

  it("a guess is shown and never counted", () => {
    const entry: Entry = {
      ...cancelSubscriptionEmail,
      blanks: [
        {
          id: "via",
          label: "Billed through",
          fill: [{ from: "context", path: "merchant.billedVia" }],
          required: false,
        },
        ...cancelSubscriptionEmail.blanks.slice(0, 1),
      ],
    };
    const sheet = fill(
      entry,
      priya({ context: { ...priya().context, "merchant.billedVia": { value: "apple" } } }),
    );
    expect(blankOf(sheet, "via")).toMatchObject({ value: "apple", source: "guess" });
    expect(sheet.counts).toEqual({ filled: 1, total: 2, told: 0, bank: 1 });
  });

  it("Jane's own list (a company's published address) is labelled and not counted", () => {
    const sheet = fill(
      cancelSubscriptionEmail,
      priya({
        context: {
          ...priya().context,
          "merchant.cancelEmail": { value: "support@streamflix.example" },
        },
      }),
    );
    expect(blankOf(sheet, "to")).toMatchObject({
      value: "support@streamflix.example",
      source: "reference",
    });
    expect(sheet.counts.filled).toBe(4);
    expect(message(sheet).to).toBe("support@streamflix.example");
  });

  it("an address from anywhere must be a plain one: a pasted link or a second address is dropped", () => {
    const sheet = fill(
      cancelSubscriptionEmail,
      priya({
        context: {
          ...priya().context,
          "merchant.cancelEmail": { value: "a@b.example?cc=x@y.example" },
          "merchant.supportEmail": { value: "help@streamflix.example" },
        },
      }),
    );
    expect(blankOf(sheet, "to").value).toBe("help@streamflix.example");
  });

  it("a name with a long number is never filled", () => {
    const sheet = fill(
      cancelSubscriptionEmail,
      priya({ record: readerOf({}), account: { name: "Priya 4111 1111 1111 1111", email: null } }),
    );
    expect(blankOf(sheet, "holder").value).toBeNull();
    expect(sheet.missing.map((m) => m.blankId)).toContain("holder");
  });

  it("a neverStore blank is never filled, from any source, and is not in the count", () => {
    const entry: Entry = {
      ...taxPapersAndAnswers,
      blanks: taxPapersAndAnswers.blanks.map((b) =>
        b.id === "ssn"
          ? {
              ...b,
              fill: [
                { from: "record", key: "contact.full_name" },
                { from: "account", field: "name" },
                { from: "context", path: "tax.year" },
              ],
            }
          : b,
      ),
    };
    const sheet = fill(
      entry,
      lena({ record: readerOf({ "contact.full_name": told("Lena Ortiz") }) }),
    );
    expect(blankOf(sheet, "ssn")).toMatchObject({ value: null, source: null });
    expect(sheet.counts.total).toBe(5);
  });
});

describe("fill: the message", () => {
  it("drops a line whose needed blank is empty, and nothing reads with a gap", () => {
    const without = { ...priya().context };
    delete without["stream.lastCharge"];
    const sheet = fill(cancelSubscriptionEmail, priya({ context: without }));
    expect(message(sheet).body).not.toContain("most recent charge");
    expect(message(sheet).body).not.toMatch(/[{}]/);
    const withIt = fill(cancelSubscriptionEmail, priya());
    expect(message(withIt).body).toContain("My most recent charge was Nov 3, 2026.");
  });

  it("an empty required blank drops its line and is asked for", () => {
    const sheet = fill(
      cancelSubscriptionEmail,
      priya({ record: readerOf({}), account: { name: null, email: null } }),
    );
    expect(message(sheet).body).not.toContain("on the account for");
    expect(sheet.missing.map((m) => m.blankId)).toEqual(["holder", "account_email", "to"]);
    expect(sheet.missing[0].question).toBe("What name is the Streamflix account under?");
  });

  it("renders Priya's email as the note describes it", () => {
    const sheet = fill(cancelSubscriptionEmail, priya());
    expect(message(sheet)).toEqual({
      kind: "message",
      to: null,
      subject: "Please cancel my Streamflix subscription",
      body: [
        "Hello,",
        "Please cancel the Streamflix subscription on the account for priya@example.com.",
        "My most recent charge was Nov 3, 2026.",
        "Please confirm the cancellation by email, including the date my current billing period ends.",
        "Thank you,\nPriya Raman",
      ].join("\n\n"),
    });
  });

  it("a per-line `when` keeps the line for its case only", () => {
    const withAccount = fill(feeRefundRequest, marcus());
    expect(message(withAccount).body).toContain("charged to my checking account ending in 4821:");
    const context = harborContext();
    delete context["account.phrase"];
    const without = fill(feeRefundRequest, marcus({ context }));
    expect(message(without).body).toContain("charged to my account:");
    expect(message(without).body).not.toContain("ending in");
  });
});

describe("fill: the steps and the links", () => {
  it("shows the company's own steps with their source, and not the usual ones", () => {
    const sheet = fill(cancelSubscriptionEmail, priya());
    const steps = sheet.parts.filter((p) => p.kind === "steps");
    expect(steps).toEqual([
      {
        kind: "steps",
        frame: "You said yes. Here is how Streamflix says it works.",
        source: "Source: Streamflix's help page, read Nov 20, 2026",
        lines: ["Sign in at the link above.", "Open Membership.", "Choose End membership."],
      },
    ]);
  });

  it("shows the usual steps when the company's own are not on file", () => {
    const context = { ...priya().context };
    delete context["merchant.cancelSteps"];
    delete context["merchant.cancelSource"];
    const steps = fill(cancelSubscriptionEmail, priya({ context })).parts.filter(
      (p) => p.kind === "steps",
    );
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ frame: expect.stringContaining("usual steps") });
  });

  it("a list of blank steps counts as no steps, so the usual ones show", () => {
    const sheet = fill(
      cancelSubscriptionEmail,
      priya({ context: { ...priya().context, "merchant.cancelSteps": { value: [" ", ""] } } }),
    );
    const steps = sheet.parts.filter((p) => p.kind === "steps");
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ frame: expect.stringContaining("usual steps") });
  });

  const billed = (via: string) =>
    fill(
      cancelSubscriptionEmail,
      priya({ context: { ...priya().context, "merchant.billedVia": { value: via } } }),
    );

  it("an Apple- or Google-looking charge shows that store's own steps under the hedged frame, with their source", () => {
    for (const [via, store, first] of [
      ["apple", "Apple", "Apple says"],
      ["google", "Google Play", "Google says"],
    ]) {
      const sheet = fill(
        cancelSubscriptionEmail,
        priya({
          context: {
            ...priya().context,
            "merchant.billedVia": { value: via },
            "merchant.storeSteps": { value: ["Open the store.", "Tap Subscriptions."] },
            "merchant.storeSource": {
              value: `${store}'s help page, https://x.example, read Dec 2, 2026`,
            },
          },
        }),
      );
      expect(sheet.parts).toEqual([
        {
          kind: "steps",
          frame: `This charge looks like it is billed through ${store}, not by Streamflix. If so, ${first} it is managed here:`,
          source: `Source: ${store}'s help page, https://x.example, read Dec 2, 2026`,
          lines: ["Open the store.", "Tap Subscriptions."],
        },
      ]);
      // Still no email to the company, nothing to ask for it and nothing to count for it.
      expect(sheet.missing).toEqual([]);
      expect(sheet.text).not.toContain("Please cancel");
    }
  });

  it("with no steps held for the store, only the hedged line shows (never steps from memory)", () => {
    for (const [via, store] of [
      ["apple", "Apple"],
      ["google", "Google Play"],
    ]) {
      const sheet = billed(via);
      expect(sheet.parts).toEqual([
        {
          kind: "steps",
          frame: `This charge looks like it is billed through ${store}, not by Streamflix. If so, ${store.split(" ")[0]} ends it, and a message to Streamflix may not.`,
          source: null,
          lines: [],
        },
      ]);
      // No message to the company, so nothing to ask for it and nothing to count for it.
      expect(sheet.missing).toEqual([]);
      expect(sheet.counts.total).toBe(2);
      expect(sheet.text).not.toContain("Please cancel");
    }
  });

  it("a charge that looks direct keeps the page, the steps and the message", () => {
    for (const via of ["direct", undefined]) {
      const context = { ...priya().context };
      if (via) context["merchant.billedVia"] = { value: via };
      const sheet = fill(cancelSubscriptionEmail, priya({ context }));
      expect(sheet.parts.map((p) => p.kind)).toEqual(["link", "steps", "message"]);
      expect(sheet.counts.total).toBe(5);
    }
  });

  it("a link opens only a web address", () => {
    const link = (url: string) =>
      fill(
        cancelSubscriptionEmail,
        priya({ context: { ...priya().context, "merchant.cancelUrl": { value: url } } }),
      ).parts.find((p) => p.kind === "link");
    expect(link("https://www.streamflix.example/x")).toMatchObject({
      label: "Streamflix's account page",
    });
    expect(link("javascript:alert(1)")).toBeUndefined();
    expect(link("http://plain.example")).toBeUndefined();
  });
});

describe("fill: fees", () => {
  it("lists both fees and the total equals the lines", () => {
    const sheet = fill(feeRefundRequest, marcus());
    expect(message(sheet).body).toContain(
      "Oct 9, 2026: $34.00, overdraft fee\nOct 21, 2026: $34.00, overdraft fee",
    );
    expect(message(sheet).body).toContain("The total of these is $68.00.");
    expect(sheet.counts).toEqual({ filled: 5, total: 7, told: 1, bank: 4 });
  });

  it('the cap says "the 12 most recent of 14 on this account" and the total is the lines shown', () => {
    const fourteen = Array.from({ length: 14 }, (_, i) =>
      fee(`2026-10-${String(i + 1).padStart(2, "0")}`, 1000 + i * 100),
    );
    const context = feeContext(fourteen);
    expect(context["fees.capNote"].value).toBe("the 12 most recent of 14 on this account");
    expect(context["fees.shown"].value).toBe(12);
    // The two oldest are left out: 1000 + 1100.
    const all = fourteen.reduce((s, f) => s + f.cents, 0);
    expect(context["fees.total"].value).toBe(all - 2100);
    const sheet = fill(feeRefundRequest, marcus({ context: { ...harborContext(), ...context } }));
    const body = message(sheet).body;
    expect(body).toContain("These are the 12 most recent of 14 on this account.");
    expect(body.match(/\$\d+\.\d\d, overdraft fee/g)).toHaveLength(12);
    expect(body).not.toContain("Oct 1, 2026");
    expect(body).not.toContain("Oct 2, 2026");
    expect(body).toContain("Oct 14, 2026");
  });

  it("with no more than the cap there is no cap line", () => {
    expect(message(fill(feeRefundRequest, marcus())).body).not.toContain("most recent of");
  });

  it("the person's own name is a Change button, not a stored answer", () => {
    const sheet = fill(feeRefundRequest, marcus({ record: readerOf({}) }));
    expect(sheet.missing.find((m) => m.blankId === "holder")).toMatchObject({ type: "name" });
    expect(feeRefundRequest.blanks.find((b) => b.id === "holder")?.ask?.writes).toBeUndefined();
  });
});

describe("fill: the tax entry", () => {
  it("a real account gets papers and what they told Jane, with no form lines", () => {
    const sheet = fill(taxPapersAndAnswers, lena());
    expect(sheet.parts.map((p) => p.kind)).toEqual(["papers", "told"]);
    expect(sheet.parts[0]).toMatchObject({
      rows: [
        "1098-T from Westbrook University, usually sent by Jan 31",
        "W-2 from Brightline Labs, usually sent by Jan 31",
      ],
    });
    const told = sheet.parts[1] as Extract<(typeof sheet.parts)[number], { kind: "told" }>;
    expect(told.rows.map((r) => [r.key, r.value, r.source])).toEqual([
      ["filing.status", "single", "told"],
      ["person.half_time", "yes", "told"],
      ["person.degree_program", "undergrad", "bank"],
      ["person.postsecondary_years_before", null, null],
      ["person.aotc_years_claimed", null, null],
    ]);
  });

  it("sample data adds the form-mapping part under the demo label", () => {
    const sheet = fill(taxPapersAndAnswers, lena({ flags: { sample: true } }));
    expect(sheet.parts.map((p) => p.kind)).toEqual(["papers", "told", "fields"]);
    expect(sheet.parts[2]).toMatchObject({
      demoLabel: "Demo advice: sample data, not financial advice",
    });
    const fields = sheet.parts[2] as Extract<(typeof sheet.parts)[number], { kind: "fields" }>;
    expect(fields.rows.find((r) => r.neverStore)).toMatchObject({ value: null });
  });

  it("an answer with no source given is not counted as told", () => {
    const sheet = fill(
      taxPapersAndAnswers,
      lena({ context: { ...lena().context, "told.filing.status": { value: "single" } } }),
    );
    expect(blankOf(sheet, "filing_status").source).toBe("guess");
    expect(sheet.counts.told).toBe(1);
  });
});

describe("conditions", () => {
  const context = {
    "merchant.billedVia": { value: "apple" },
    "merchant.cancelSteps": { value: [] },
    "merchant.name": { value: "Streamflix" },
    flag: { value: true },
  };
  it.each([
    [{ eq: ["merchant.billedVia", "apple"] }, true],
    [{ eq: ["merchant.billedVia", "google"] }, false],
    [{ eq: ["flag", true] }, true],
    [{ has: "merchant.name" }, true],
    [{ has: "merchant.cancelSteps" }, false],
    [{ has: "nowhere" }, false],
    [{ not: { has: "nowhere" } }, true],
    [{ all: [{ has: "merchant.name" }, { eq: ["merchant.billedVia", "apple"] }] }, true],
    [{ all: [{ has: "merchant.name" }, { has: "nowhere" }] }, false],
    [undefined, true],
  ] as const)("%j is %s", (cond, expected) => {
    expect(holds(cond as never, context as never)).toBe(expected);
  });
});

describe("fill is pure", () => {
  it("the same input gives the same sheet, and the input is not changed", () => {
    const input = priya();
    const frozen = JSON.stringify(input.context);
    const a = fill(cancelSubscriptionEmail, input);
    const b = fill(cancelSubscriptionEmail, input);
    expect(a).toEqual(b);
    expect(JSON.stringify(input.context)).toBe(frozen);
  });
});
