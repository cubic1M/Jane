import type { Cond, Entry } from "@/lib/prefill/types";

// Prefill entry K2 (design note, Addendum L): the message asking a company to refund charges that look
// wrong, about one merchant. For three kinds of card: a charge made twice (only the extra is asked
// back: one purchase stays), a charge after the person cancelled, and a free trial that turned into a
// charge (the full-price charge). The charges listed, their total and the reason are read from the
// finding's own evidence (the loader: charges.lines, charges.total, charges.why, a closed set of
// sentences, never typed); the total is the card's own figure. Jane says only that the charges "look"
// wrong, never that money is owed. Templates only, no model text. Steps appear only after the person's
// own Yes and say whose words they are.
const BILLED_DIRECT: Cond = {
  all: [
    { not: { eq: ["merchant.billedVia", "apple"] } },
    { not: { eq: ["merchant.billedVia", "google"] } },
  ],
};

export const requestRefund: Entry = {
  id: "request-refund",
  version: 1,
  title: "Asking for a refund",
  kind: "email",
  about: "merchant",
  leadsFrom: { findingTypes: ["duplicate_charge", "charge_after_cancel", "trial_conversion"] },
  blanks: [
    {
      id: "merchant",
      label: "Company",
      fill: [{ from: "context", path: "merchant.name" }],
      required: true,
    },
    {
      id: "charge_lines",
      label: "The charges",
      fill: [{ from: "context", path: "charges.lines" }],
      format: "list",
      required: true,
    },
    {
      id: "total",
      label: "Total of these charges",
      fill: [{ from: "context", path: "charges.total" }],
      format: "money",
      required: true,
    },
    {
      id: "why",
      label: "Why they look wrong",
      fill: [{ from: "context", path: "charges.why" }],
      required: true,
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
      required: false,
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
        "This charge looks like it is billed through Apple, not by {merchant}. If so, Apple handles refunds for it, and a message to {merchant} may not get one.",
      lines: [],
    },
    {
      kind: "steps",
      when: { eq: ["merchant.billedVia", "google"] },
      frame:
        "This charge looks like it is billed through Google Play, not by {merchant}. If so, Google handles refunds for it, and a message to {merchant} may not get one.",
      lines: [],
    },
    {
      kind: "steps",
      when: BILLED_DIRECT,
      frame: "You said yes. These are the usual steps; {merchant}'s own page may differ.",
      lines: [
        "Contact {merchant}'s support and ask about the charges listed.",
        "Jane can only see that the charges look alike or unexpected, so check they really are wrong first.",
        "If the company says no or does not answer, your card company has its own process to dispute a charge.",
      ],
    },
    {
      kind: "message",
      when: BILLED_DIRECT,
      to: "to",
      subject: "Question about charges from {merchant}",
      lines: [
        { text: "Hello," },
        { text: "I'm writing about these charges from {merchant}:" },
        { text: "{charge_lines}" },
        { text: "{why}" },
        { text: "The email on the account is {account_email}.", needs: ["account_email"] },
        { text: "Could you please check them, and refund {total} if they are not right?" },
        { text: "Thank you," },
        { text: "{holder}", tight: true },
      ],
    },
  ],
  check: { kind: "outcome", watch: "refund" },
};
