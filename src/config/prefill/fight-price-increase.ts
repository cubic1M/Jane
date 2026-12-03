import type { Cond, Entry } from "@/lib/prefill/types";

// Prefill entry K1 (design note, Addendum L): the message to a company after its price went up, about
// one merchant. Only for a price_increase card. Templates only, no model text. The prices and the day
// it rose are read from the finding's own stream (the loader: price.before, price.now, price.rose_on);
// nothing here promises a price or names a plan. Steps appear only after the person's own Yes and say
// whose words they are (Jane's general guidance: no company page says how to ask).
// A charge that looks billed through an app store is the store's to bill: the sheet says so, hedged,
// and offers no message to the company.
const BILLED_DIRECT: Cond = {
  all: [
    { not: { eq: ["merchant.billedVia", "apple"] } },
    { not: { eq: ["merchant.billedVia", "google"] } },
  ],
};

export const fightPriceIncrease: Entry = {
  id: "fight-price-increase",
  version: 1,
  title: "Asking about a new price",
  kind: "email",
  about: "merchant",
  leadsFrom: { findingTypes: ["price_increase"] },
  blanks: [
    {
      id: "merchant",
      label: "Company",
      fill: [{ from: "context", path: "merchant.name" }],
      required: true,
    },
    {
      id: "price_before",
      label: "Price before",
      fill: [{ from: "context", path: "price.before" }],
      format: "money",
      required: true,
    },
    {
      id: "price_now",
      label: "Price now",
      fill: [{ from: "context", path: "price.now" }],
      format: "money",
      required: true,
    },
    {
      id: "rose_on",
      label: "First charge at the new price",
      fill: [{ from: "context", path: "price.rose_on" }],
      format: "date",
      required: false,
    },
    {
      id: "holder",
      when: BILLED_DIRECT,
      label: "Name on the account",
      required: true,
      fill: [
        { from: "record", key: "merchant.account_holder_name", about: "subject" },
        { from: "record", key: "contact.full_name" },
        { from: "account", field: "name" },
      ],
      ask: {
        question: "What name is the {merchant} account under?",
        type: "name",
        writes: "merchant.account_holder_name",
        about: "subject",
      },
    },
    {
      id: "account_email",
      when: BILLED_DIRECT,
      label: "Email on the account",
      required: true,
      fill: [
        { from: "record", key: "merchant.account_email", about: "subject" },
        { from: "record", key: "contact.email" },
        { from: "account", field: "email" },
      ],
      ask: {
        question: "Which email does {merchant} have for you?",
        type: "email",
        writes: "merchant.account_email",
        about: "subject",
      },
    },
    {
      id: "to",
      when: BILLED_DIRECT,
      label: "Their support email",
      required: false,
      fill: [
        { from: "record", key: "merchant.support_email", about: "subject" },
        { from: "context", path: "merchant.supportEmail" },
      ],
      ask: {
        question: "If {merchant}'s help page lists a support email, paste it here.",
        type: "email",
        writes: "merchant.support_email",
        about: "subject",
      },
    },
  ],
  parts: [
    { kind: "link", label: "{merchant} support", from: "merchant.supportUrl", when: BILLED_DIRECT },
    {
      kind: "steps",
      when: { eq: ["merchant.billedVia", "apple"] },
      frame:
        "This charge looks like it is billed through Apple, not by {merchant}. If so, Apple bills it, and a message to {merchant} may not change what it charges.",
      lines: [],
    },
    {
      kind: "steps",
      when: { eq: ["merchant.billedVia", "google"] },
      frame:
        "This charge looks like it is billed through Google Play, not by {merchant}. If so, Google bills it, and a message to {merchant} may not change what it charges.",
      lines: [],
    },
    {
      kind: "steps",
      when: BILLED_DIRECT,
      frame: "You said yes. These are the usual steps; {merchant}'s own page may differ.",
      lines: [
        "Contact {merchant}'s support, by chat or email.",
        "Ask whether your previous price, a loyalty discount, or a cheaper plan with the same service is available.",
        "If they offer something, check the new price and how long it lasts before you accept.",
      ],
    },
    {
      kind: "message",
      when: BILLED_DIRECT,
      to: "to",
      subject: "Question about my new {merchant} price",
      lines: [
        { text: "Hello," },
        {
          text: "I'm writing about my {merchant} subscription on the account for {account_email}.",
        },
        {
          text: "The price went up from {price_before} to {price_now}.",
          needs: ["price_before", "price_now"],
        },
        { text: "The first charge at the new price was {rose_on}.", needs: ["rose_on"] },
        {
          text: "Could you tell me whether my previous price, or a cheaper plan with the same service, is available?",
        },
        { text: "Thank you," },
        { text: "{holder}", tight: true },
      ],
    },
  ],
  check: { kind: "outcome", watch: "bill_drops" },
};
