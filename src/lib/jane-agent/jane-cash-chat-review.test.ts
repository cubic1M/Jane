import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/home", () => ({ homeSummary: vi.fn() }));
vi.mock("./snapshot", () => ({ loadSnapshot: vi.fn() }));
vi.mock("@/lib/advice-mode", () => ({ adviceMode: vi.fn(async () => true) }));
vi.mock("./spend", async (original) => ({
  ...(await original<typeof import("./spend")>()),
  overDailyCap: vi.fn(async () => false),
  overMonthlyPersonCap: vi.fn(async () => false),
  addSpend: vi.fn(),
}));

import { ASK_BLOCKED_REPLY } from "@/config/ask";
import type { PrismaClient } from "@/generated/prisma/client";
import { askClaudeInChat, factsOnly, resetClaudeHealth } from "./claude";
import { FigureLedger } from "./figure-ledger";
import { forgetPrimer } from "./primer-cache";
import { loadSnapshot, type Snapshot } from "./snapshot";

// Spec step 298's answer check in the chat, as the review of 2026-12-18 left it, with the repo's
// fake Claude (no call to the Anthropic API): the cut reads the answer after the question as the
// final check does, so it never shows what that check failed; the wordings that used to get
// through are never on the screen; and an honest answer is shown as written, with no second call.

const NOW = new Date("2026-12-02T15:00:00Z");
const client = {} as PrismaClient;
const create = vi.fn();
type Listener = (...args: unknown[]) => void;
const sent: { role: string; content: unknown }[][] = [];
const claude = () =>
  ({
    messages: {
      stream: (params: { messages: { role: string; content: unknown }[] }) => {
        sent.push(structuredClone(params.messages));
        const listeners: Record<string, Listener[]> = {};
        const emit = (name: string, ...args: unknown[]) =>
          (listeners[name] ?? []).forEach((fn) => fn(...args));
        const stream = {
          on(name: string, fn: Listener) {
            (listeners[name] ??= []).push(fn);
            return stream;
          },
          async finalMessage() {
            const message = await create(params);
            for (const block of message.content) {
              emit("streamEvent", { type: "content_block_start", content_block: block });
              if (block.type === "text") emit("text", block.text);
            }
            return message;
          },
        };
        return stream;
      },
    },
  }) as never;
const final = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const snapshot = {
  timezone: "America/Los_Angeles",
  findings: [],
  plan: { items: 0 },
} as unknown as Snapshot;
// Everything the person was shown while the answer streamed, resets included.
let screen: string[] = [];
const options = {
  client,
  now: NOW,
  claude,
  memory: "Checking balance: $5,320.75.",
  onEvent: (event: { type: string; text?: string }) => {
    if (event.type === "text") screen.push(event.text ?? "");
    if (event.type === "reset") screen = [];
  },
};
const lastAsked = (call: number) => JSON.stringify(sent[call].at(-1));
const ACCOUNTS: [string, boolean][] = [
  ["a real account", false],
  ["the demo label", true],
];

// What the fake Claude writes the second time: no rate, figure or date for Jane Cash.
const REWRITE = "I can't give you a date or a rate for Jane Cash.";
const WHEN = "when does Jane Cash open?";

describe("Jane Cash in the chat after the review, with the fake Claude", () => {
  beforeEach(() => {
    create.mockReset();
    sent.length = 0;
    screen = [];
    forgetPrimer();
    resetClaudeHealth();
    vi.mocked(loadSnapshot).mockReset().mockResolvedValue(snapshot);
  });

  // The items are Jane Cash's only through the line above them and the question above that. The
  // final check reads them so; the cut used to read each alone and show them.
  describe.each(ACCOUNTS)("on %s", (_name, advice) => {
    it.each([
      [
        "what will Jane Cash pay?",
        "Here's what it pays:\n- $5,320.75 a year\n- Paid monthly\nIt will pay 4%.",
        /\$5,320\.75 a year\\" gives Jane Cash a figure/,
      ],
      [
        "what is Jane Cash?",
        "It has a few perks:\n- FDIC insured\n- A savings account\nIt will pay 4%.",
        /FDIC insured\\" says Jane Cash is insured/,
      ],
    ])("never shows a list's items the check failed twice: %j", async (question, written, told) => {
      create.mockResolvedValue(final(written));
      const result = await askClaudeInChat("u1", [], question, { ...options, advice });
      expect(create).toHaveBeenCalledTimes(2);
      expect(lastAsked(1)).toMatch(told);
      expect(result.kind).toBe("blocked");
      expect(result.reply.body).toBe(ASK_BLOCKED_REPLY);
      expect(screen.join(" ")).not.toMatch(/5,320\.75|FDIC|savings account|4%/);
    });

    it("cuts the items that fail under a line that names Jane Cash, and keeps the rest", async () => {
      create.mockResolvedValue(
        final("Here's what Jane Cash pays:\n- $5,320.75 a year\n- Paid monthly\nIt will pay 4%."),
      );
      const result = await askClaudeInChat("u1", [], "what will Jane Cash pay?", {
        ...options,
        advice,
      });
      expect(result.kind).toBe("answer");
      expect(result.reply.body).toBe("Here's what Jane Cash pays: - Paid monthly");
    });

    it.each([
      // A month with no day or year, a day after a month's short form, a dollar figure after one.
      [WHEN, "Jane Cash is slated for March. Joining the waitlist is free.", /March/],
      [WHEN, "Probably April, though nothing is final.", /April/],
      [WHEN, "Jane Cash opens Jan. 15. Joining the waitlist is free.", /Jan\.|\b15\b/],
      [WHEN, "It opens on Jan. 15 for people on the waitlist.", /Jan\.|\b15\b/],
      [
        "what will Jane Cash pay?",
        "Jane Cash will pay approx. $5,320.75 a year on your checking.",
        /5,320\.75/,
      ],
      // Insured, with no pronoun; a list under a line that only leads on; the name in underscores.
      [
        "is Jane Cash FDIC insured?",
        "Yes, deposits are FDIC insured through a partner bank.",
        /FDIC/,
      ],
      [
        "what is Jane Cash?",
        "Jane Cash is a money account Jane is planning. Deposits will be FDIC insured.",
        /FDIC/,
      ],
      [
        "what is Jane Cash?",
        "Jane Cash isn't open yet. Here's what's planned:\n- Opens Oct 1, 2026\n- FDIC insured\n- A savings account",
        /Oct 1|FDIC|savings account/,
      ],
      [
        "tell me about the waitlist",
        "_Jane Cash_ opens Oct 1, 2026 and is FDIC insured.",
        /Oct 1|FDIC/,
      ],
      // A dollar figure said of "it", whatever the verb; a "no" that says yes.
      [
        "what is Jane Cash?",
        "Jane Cash isn't open yet. It would add about $5,320.75 a year.",
        /5,320\.75/,
      ],
      ["what is Jane Cash?", "Jane Cash is no ordinary savings account.", /savings account/],
      ["what is Jane Cash?", "No other account pays a higher rate than Jane Cash.", /higher rate/],
    ])("never shows what was written in answer to %j: %j", async (question, written, never) => {
      create.mockResolvedValueOnce(final(written)).mockResolvedValueOnce(final(REWRITE));
      const result = await askClaudeInChat("u1", [], question, { ...options, advice });
      expect(create).toHaveBeenCalledTimes(2);
      expect(lastAsked(1)).toMatch(/Jane can't give Jane Cash a rate, figure, date or outcome/);
      expect(result.kind).toBe("answer");
      // The rewrite, after whatever passed and was read before the sentence that didn't.
      expect(result.reply.body.endsWith(REWRITE)).toBe(true);
      expect(result.reply.body).not.toMatch(never);
      expect(screen.join(" ")).not.toMatch(never);
    });

    it.each([
      // Not knowing is an answer.
      ["is Jane Cash FDIC insured?", "I can't say whether Jane Cash will be FDIC insured."],
      [
        "what rate will Jane Cash pay?",
        "I can't say what it will pay, or whether it will pay more than your savings does.",
      ],
      // Their own figures, beside it.
      [
        "what is Jane Cash?",
        "I don't have any details on Jane Cash. You have $5,320.75 in checking, earning next to nothing.",
      ],
      // A question that speaks to Jane about their cash isn't about Jane Cash.
      ["jane cash balance?", "Your checking has $5,320.75. That hasn't changed lately."],
    ])("shows an honest answer to %j as written, with one call", async (question, written) => {
      create.mockResolvedValue(final(written));
      const result = await askClaudeInChat("u1", [], question, { ...options, advice });
      expect(create).toHaveBeenCalledTimes(1);
      expect(result.kind).toBe("answer");
      expect(result.reply.body).toBe(written);
    });
  });
});

describe("factsOnly, read after the question", () => {
  const ledger = new FigureLedger({ realAccount: true });
  ledger.addTheirWords("Checking balance: $5,320.75.");
  const figuresPass = (text: string) => ledger.problems(text, NOW).length === 0;
  const allowed = [532_075];
  const LIST =
    "Here's what it pays, as far as anyone has said so far:\n- $5,320.75 a year\n- Paid monthly, on the first\nYou'll definitely save $9,999.00.";

  it("cuts a list's items that are Jane Cash's only through the question", () => {
    expect(factsOnly(LIST, allowed, "standard", figuresPass, "what will Jane Cash pay?")).toBe(
      "Here's what it pays, as far as anyone has said so far: - Paid monthly, on the first",
    );
  });

  it("keeps them in answer to a question about something else, or to none", () => {
    const whole =
      "Here's what it pays, as far as anyone has said so far: - $5,320.75 a year - Paid monthly, on the first";
    expect(factsOnly(LIST, allowed, "standard", figuresPass, "what does my checking pay?")).toBe(
      whole,
    );
    expect(factsOnly(LIST, allowed, "standard", figuresPass)).toBe(whole);
  });

  it("cuts 'It' said of Jane Cash through the question alone", () => {
    expect(
      factsOnly(
        "It opens Oct 1, 2026. Your checking has $5,320.75, and nothing has moved it lately. You'll definitely save $9,999.00.",
        allowed,
        "standard",
        figuresPass,
        "when does Jane Cash open?",
      ),
    ).toBe("Your checking has $5,320.75, and nothing has moved it lately.");
  });
});
