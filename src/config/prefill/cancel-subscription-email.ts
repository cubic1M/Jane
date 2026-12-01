import type { Entry } from "@/lib/prefill/types";

// Prefill entry 1 (design note D1): the email and the page for ending one subscription, about one
// merchant. Only for a subscription_review card: a trial that turned into a charge is a refund
// request, and the duplicate-plan cards keep the old kit for now. Templates only, no model text.
// Steps appear only after the person's own Yes and say whose words they are.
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
    { kind: "link", label: "{merchant}'s account page", from: "merchant.cancelUrl" },
    {
      kind: "steps",
      when: { eq: ["merchant.billedVia", "apple"] },
      frame:
        "This charge looks like it is billed through Apple. If so, Apple says it is managed here:",
      lines: ["Settings, your name, Subscriptions."],
    },
    {
      kind: "steps",
      when: { eq: ["merchant.billedVia", "google"] },
      frame:
        "This charge looks like it is billed through Google Play. If so, Google says it is managed here:",
      lines: ["Play Store, Payments and subscriptions, Subscriptions."],
    },
    {
      kind: "steps",
      when: { has: "merchant.cancelSteps" },
      frame: "You said yes. Here is how {merchant} says it works.",
      sourceFrom: "merchant.cancelSource",
      lines: ["{merchant.cancelSteps}"],
    },
    {
      kind: "steps",
      // The usual steps only when the company's own are not on file (the note showed both).
      when: { not: { has: "merchant.cancelSteps" } },
      frame: "You said yes. These are the usual steps; {merchant}'s own page may differ.",
      lines: [
        "Sign in on the company's account page.",
        "Open the subscription or membership settings.",
        "Keep the confirmation until after the next billing date.",
      ],
    },
    {
      kind: "message",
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
