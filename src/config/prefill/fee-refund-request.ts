import type { Entry } from "@/lib/prefill/types";

// Prefill entry 2 (design note D2): a message asking the bank to review fees, about one bank
// account, pasted into the bank's own app or site. The fee lines are the ones listed and the total
// is the sum of those lines (src/lib/prefill/fee-lines.ts); with more than the cap the message says
// so. No bank email is assumed: To is filled only from what the person gave. A finding made only of
// annual-fee rows keeps its call script (the loader decides, not this entry).
export const feeRefundRequest: Entry = {
  id: "fee-refund-request",
  version: 1,
  title: "Asking the bank to review fees",
  kind: "email",
  about: "bank_account",
  leadsFrom: { findingTypes: ["bank_fees"] },
  blanks: [
    {
      id: "bank",
      label: "Bank",
      fill: [{ from: "context", path: "bank.name" }],
      required: true,
    },
    {
      id: "account",
      label: "Account",
      fill: [{ from: "context", path: "account.phrase" }],
      required: false,
    },
    {
      id: "fee_lines",
      label: "The fees",
      fill: [{ from: "context", path: "fees.lines" }],
      format: "list",
      required: true,
    },
    {
      id: "total",
      label: "Total of these fees",
      fill: [{ from: "context", path: "fees.total" }],
      format: "money",
      required: true,
    },
    {
      id: "cap_note",
      label: "How many are listed",
      fill: [{ from: "context", path: "fees.capNote" }],
      required: false,
    },
    {
      id: "holder",
      label: "Name on the account",
      required: true,
      fill: [
        { from: "record", key: "contact.full_name" },
        { from: "account", field: "name" },
      ],
      // No `writes`: the person's own name is changed on What Jane knows, so here it is a Change
      // button to that page, not an answer the sheet stores.
      ask: { question: "What name is the account under?", type: "name" },
    },
    {
      id: "to",
      label: "The bank's email",
      required: false,
      fill: [{ from: "record", key: "bank.support_email", about: "subject" }],
      ask: {
        question: "If {bank} gave you an email for this, paste it here.",
        type: "email",
        writes: "bank.support_email",
        about: "subject",
      },
    },
  ],
  parts: [
    {
      kind: "steps",
      frame: "You said yes. Banks usually take this through:",
      lines: [
        "The app or website's Messages, Help or Chat, or the number on the back of your card.",
      ],
    },
    {
      kind: "message",
      to: "to",
      subject: "Request to review fees on my account",
      lines: [
        { text: "Hello," },
        {
          text: "I'm writing about these fees charged to my {account}:",
          when: { has: "account.phrase" },
        },
        {
          text: "I'm writing about these fees charged to my account:",
          when: { not: { has: "account.phrase" } },
        },
        { text: "{fee_lines}" },
        { text: "These are {cap_note}.", needs: ["cap_note"] },
        {
          text: "The total of these is {total}. Could you please review them, and refund them as a courtesy if you can? If you can't, I'd be grateful to know why.",
        },
        { text: "Thank you," },
        { text: "{holder}", tight: true },
      ],
    },
  ],
  check: { kind: "outcome", watch: "fee_refund" },
};
