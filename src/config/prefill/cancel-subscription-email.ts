import type { Cond, Entry } from "@/lib/prefill/types";

// Prefill entry 1 (design note D1): the email and the page for ending one subscription, about one
// merchant. Only for a subscription_review card: a trial that turned into a charge is a refund
// request, and the duplicate-plan cards keep the old kit for now. Templates only, no model text.
// Steps appear only after the person's own Yes and say whose words they are.
// The charge does not look billed through an app store: the company ends it, so its page, its steps and
// a message to it apply. (When it looks billed through Apple or Google, the app store ends it and a
// message to the company may not do it: the sheet says so, hedged, and offers none of these.)
const BILLED_DIRECT: Cond = {
  all: [
    { not: { eq: ["merchant.billedVia", "apple"] } },
    { not: { eq: ["merchant.billedVia", "google"] } },
  ],
};

export const cancelSubscriptionEmail: Entry = {
  id: "cancel-subscription-email",
  version: 1,
  title: "Ending a subscription",
  kind: "email",
  about: "merchant",
  leadsFrom: { findingTypes: ["subscription_review"] },
  blanks: [
    {
      id: "merchant",
      label: "Company",
      fill: [{ from: "context", path: "merchant.name" }],
      required: true,
    },
    {
      id: "last_charge",
      label: "Latest charge",
      fill: [{ from: "context", path: "stream.lastCharge" }],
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
        { from: "context", path: "merchant.cancelEmail" },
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
    {
      kind: "link",
      label: "{merchant}'s account page",
      from: "merchant.cancelUrl",
      when: BILLED_DIRECT,
    },
    // An app-store charge: the store's own steps with their source when Jane holds them, else only
    // the hedged line (never steps from memory).
    {
      kind: "steps",
      when: { all: [{ eq: ["merchant.billedVia", "apple"] }, { has: "merchant.storeSteps" }] },
      frame:
        "This charge looks like it is billed through Apple, not by {merchant}. If so, Apple says it is managed here:",
      sourceFrom: "merchant.storeSource",
      lines: ["{merchant.storeSteps}"],
    },
    {
      kind: "steps",
      when: {
        all: [{ eq: ["merchant.billedVia", "apple"] }, { not: { has: "merchant.storeSteps" } }],
      },
      frame:
        "This charge looks like it is billed through Apple, not by {merchant}. If so, Apple ends it, and a message to {merchant} may not.",
      lines: [],
    },
    {
      kind: "steps",
      when: { all: [{ eq: ["merchant.billedVia", "google"] }, { has: "merchant.storeSteps" }] },
      frame:
        "This charge looks like it is billed through Google Play, not by {merchant}. If so, Google says it is managed here:",
      sourceFrom: "merchant.storeSource",
      lines: ["{merchant.storeSteps}"],
    },
    {
      kind: "steps",
      when: {
        all: [{ eq: ["merchant.billedVia", "google"] }, { not: { has: "merchant.storeSteps" } }],
      },
      frame:
        "This charge looks like it is billed through Google Play, not by {merchant}. If so, Google ends it, and a message to {merchant} may not.",
      lines: [],
    },
    {
      kind: "steps",
      when: { all: [BILLED_DIRECT, { has: "merchant.cancelSteps" }] },
      frame: "You said yes. Here is how {merchant} says it works.",
      sourceFrom: "merchant.cancelSource",
      lines: ["{merchant.cancelSteps}"],
    },
    {
      kind: "steps",
      // The usual steps only when the company's own are not on file (the note showed both).
      when: { all: [BILLED_DIRECT, { not: { has: "merchant.cancelSteps" } }] },
      frame: "You said yes. These are the usual steps; {merchant}'s own page may differ.",
      lines: [
        "Sign in on the company's account page.",
        "Open the subscription or membership settings.",
        "Keep the confirmation until after the next billing date.",
      ],
    },
    {
      kind: "message",
      when: BILLED_DIRECT,
      to: "to",
      subject: "Please cancel my {merchant} subscription",
      lines: [
        { text: "Hello," },
        { text: "Please cancel the {merchant} subscription on the account for {account_email}." },
        { text: "My most recent charge was {last_charge}.", needs: ["last_charge"] },
        {
          text: "Please confirm the cancellation by email, including the date my current billing period ends.",
        },
        { text: "Thank you," },
        { text: "{holder}", tight: true },
      ],
    },
  ],
  check: { kind: "outcome", watch: "charge_stops" },
};
