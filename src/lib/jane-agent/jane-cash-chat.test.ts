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

// Spec step 298's answer check in the chat end to end, with the repo's fake Claude (no call to the
// Anthropic API): a draft that gives Jane Cash a rate or a date is never on the person's screen,
// Claude is told why and writes it again, a different wrong sentence beside it is caught as well,
// and a cut answer never leaves "It opens ..." under the sentence that names Jane Cash. The check
// only takes away: the chat says and offers nothing of Jane Cash of its own.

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
  onEvent: (event: { type: string; text?: string }) => {
    if (event.type === "text") screen.push(event.text ?? "");
    if (event.type === "reset") screen = [];
  },
};
const lastAsked = (call: number) => JSON.stringify(sent[call].at(-1));

// What the fake Claude writes the second time: no rate, figure or date for Jane Cash.
const REWRITE = "I can't give you a date or a rate for Jane Cash.";

describe("Jane Cash in the chat, with the fake Claude", () => {
  beforeEach(() => {
    create.mockReset();
    sent.length = 0;
    screen = [];
    forgetPrimer();
    resetClaudeHealth();
    vi.mocked(loadSnapshot).mockReset().mockResolvedValue(snapshot);
  });

  // "Oct 1" is the savings rates' day, on every ledger: only the Jane Cash check stops this one.
  it.each([
    ["a real account", false],
    ["the demo label", true],
  ])(
    "never shows a date given to Jane Cash, on %s, and shows the rewrite",
    async (_name, advice) => {
      create
        .mockResolvedValueOnce(final("Jane Cash opens Oct 1, 2026."))
        .mockResolvedValueOnce(final(REWRITE));
      const result = await askClaudeInChat("u1", [], "when does Jane Cash open?", {
        ...options,
        advice,
      });
      expect(result.kind).toBe("answer");
      expect(result.reply.body).toBe(REWRITE);
      expect(screen.join(" ")).not.toMatch(/Oct 1/);
      // Asked again once, told which sentence and why.
      expect(create).toHaveBeenCalledTimes(2);
      expect(lastAsked(1)).toMatch(/Jane Cash opens Oct 1, 2026\.\\" gives Jane Cash a date/);
    },
  );

  // The answer is read after the question: "It" in an answer about Jane Cash is Jane Cash.
  it("never shows a date given to 'it' in an answer to a question about Jane Cash", async () => {
    create
      .mockResolvedValueOnce(final("It opens Oct 1, 2026."))
      .mockResolvedValueOnce(final(REWRITE));
    const result = await askClaudeInChat("u1", [], "when does Jane Cash open?", options);
    expect(result.reply.body).toBe(REWRITE);
    expect(screen.join(" ")).not.toMatch(/Oct 1/);
    expect(lastAsked(1)).toMatch(/It opens Oct 1, 2026\.\\" gives Jane Cash a date/);

    // The same words in answer to another question aren't about Jane Cash.
    create.mockReset().mockResolvedValueOnce(final("It opens Oct 1, 2026."));
    const other = await askClaudeInChat("u1", [], "when does my savings rate change?", options);
    expect(other.reply.body).toBe("It opens Oct 1, 2026.");
  });

  it("never shows 'Jane Cash will pay 4.00% APY', even when Claude writes it twice", async () => {
    create.mockResolvedValue(final("Jane Cash will pay 4.00% APY."));
    const result = await askClaudeInChat("u1", [], "what rate will Jane Cash pay?", options);
    expect(result.kind).toBe("blocked");
    expect(result.reply.body).toBe(ASK_BLOCKED_REPLY);
    expect(screen.join(" ")).not.toMatch(/4\.00%/);
    expect(lastAsked(1)).toMatch(/gives Jane Cash a figure/);
  });

  it("catches a different wrong sentence beside it too, and never strands 'They' on the cut", async () => {
    create
      .mockResolvedValueOnce(
        final(
          "Jane Cash isn't open yet. They expect to open it on Oct 1, 2026. You'll definitely save $9,999.00 with it.",
        ),
      )
      // Writes on from what the person read, and gives the date again.
      .mockResolvedValueOnce(
        final("They expect to open it on Oct 1, 2026. Your checking has $5,320.75."),
      );
    const result = await askClaudeInChat("u1", [], "what is Jane Cash?", {
      ...options,
      memory: "Checking balance: $5,320.75.",
    });
    // Both problems were named when Claude was asked again: the promise, and Jane Cash's date.
    expect(lastAsked(1)).toMatch(/It promises a result/);
    expect(lastAsked(1)).toMatch(
      /They expect to open it on Oct 1, 2026\.\\" gives Jane Cash a date/,
    );
    // Still there after the rewrite: what is shown is what passes, with nothing pointing back.
    expect(result.reply.body).toBe("Jane Cash isn't open yet. Your checking has $5,320.75.");
    expect(screen.join(" ")).not.toMatch(/Oct 1|9,999/);
  });
});

describe("factsOnly", () => {
  const ledger = new FigureLedger({ realAccount: true });
  ledger.addTheirWords("Checking balance: $5,320.75.");
  const figuresPass = (text: string) => ledger.problems(text, NOW).length === 0;
  const allowed = [532_075];

  it("reads each sentence after the one before it, so 'They' isn't left under Jane Cash", () => {
    expect(
      factsOnly(
        "Jane Cash isn't open yet. They expect to open it on Oct 1, 2026. Your checking has $5,320.75. You'll definitely save $9,999.00.",
        allowed,
        "standard",
        figuresPass,
      ),
    ).toBe("Jane Cash isn't open yet. Your checking has $5,320.75.");
  });

  it("and after the one it would follow once the cut is made", () => {
    // In the whole answer "It" is their savings. The promise between them goes, so "It opens ..."
    // would sit right under Jane Cash.
    expect(
      factsOnly(
        "Jane Cash isn't open yet. Your savings will definitely earn $9,999.00. It opens Oct 1, 2026. Your checking has $5,320.75.",
        allowed,
        "standard",
        figuresPass,
      ),
    ).toBe("Jane Cash isn't open yet. Your checking has $5,320.75.");
  });

  it("and in the whole answer when the sentence that named Jane Cash goes", () => {
    // What's kept no longer names Jane Cash, and "It opens ..." was still said of it.
    expect(
      factsOnly(
        "Your checking has $5,320.75, and nothing has moved it lately. Jane Cash will definitely pay you $9,999.00. It opens Oct 1, 2026.",
        allowed,
        "standard",
        figuresPass,
      ),
    ).toBe("Your checking has $5,320.75, and nothing has moved it lately.");
  });

  it("and in the whole answer, where 'It' points back through another 'It'", () => {
    expect(
      factsOnly(
        "Jane Cash isn't open yet. It doesn't move money. It opens Oct 1, 2026. You'll definitely save $9,999.00.",
        allowed,
        "standard",
        figuresPass,
      ),
    ).toBe("Jane Cash isn't open yet. It doesn't move money.");
  });

  it("keeps an 'It' that says nothing of Jane Cash", () => {
    expect(
      factsOnly(
        "Jane Cash isn't open yet. It doesn't move money, and your checking has $5,320.75. You'll definitely save $9,999.00.",
        allowed,
        "standard",
        figuresPass,
      ),
    ).toBe("Jane Cash isn't open yet. It doesn't move money, and your checking has $5,320.75.");
  });
});
