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

import type { PrismaClient } from "@/generated/prisma/client";
import { homeSummary } from "@/lib/home";
import { askClaudeInChat, resetClaudeHealth } from "./claude";
import { forgetPrimer } from "./primer-cache";
import { loadSnapshot, type Snapshot } from "./snapshot";

// The chat end to end with the repo's fake Claude (no call to the Anthropic API): an answer that
// writes a date year-month-day is shown in the page's words; a real account is never told to
// move money or start a fund while a sample person under the demo label still can be; a rate no
// tool gave is never worked on.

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
const options = { client, now: NOW, claude };
let ids = 0;
const toolUse = (name: string, input: object = {}) => ({
  stop_reason: "tool_use",
  content: [{ type: "tool_use", id: `t${++ids}`, name, input }],
});
const final = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const snapshot = {
  timezone: "America/Los_Angeles",
  findings: [],
  plan: { items: 0 },
} as unknown as Snapshot;
const lastToolResult = (call: number) =>
  (sent[call].at(-1)!.content as { content: string }[])[0].content;

describe("the chat's answers, with the fake Claude", () => {
  beforeEach(() => {
    create.mockReset();
    sent.length = 0;
    forgetPrimer();
    resetClaudeHealth();
    vi.mocked(loadSnapshot).mockReset().mockResolvedValue(snapshot);
    vi.mocked(homeSummary).mockReset();
  });

  it("shows a date the way the pages write it, even if Claude wrote it year-month-day", async () => {
    create.mockResolvedValueOnce(
      final("I found no bank fees. My data runs from 2025-12-01 to 2026-11-28."),
    );
    const result = await askClaudeInChat("u1", [], "what fees did I pay?", options);
    expect(result.reply.body).toContain("Dec 1, 2025 to Nov 28, 2026");
    expect(result.reply.body).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("sends Claude a date the way the pages write it, and the person's numbers too", async () => {
    vi.mocked(homeSummary).mockResolvedValue({
      safeToSpend: {
        safeCents: 123_456,
        payday: "2026-12-15",
        balanceCents: 300_000,
        billsCents: 50_000,
        budgetsLeftCents: 0,
        goalsCents: 0,
        setAsideCents: 0,
      },
    } as never);
    create
      .mockResolvedValueOnce(toolUse("safe_to_spend"))
      .mockResolvedValueOnce(final("You have $1,234.56 to spend until Dec 15, 2026."));
    const result = await askClaudeInChat("u1", [], "what can I spend?", options);
    expect(JSON.parse(lastToolResult(1)).until).toBe("Dec 15, 2026");
    expect(JSON.stringify(create.mock.calls[0][0].system)).toContain("today is Dec 2, 2026");
    expect(result.reply.body).toBe("You have $1,234.56 to spend until Dec 15, 2026.");
  });

  const Q8 =
    "Your $1,180.00 card is the first thing to clear. Pay off the cards, then start a broad index fund.";
  it("a sample person under the demo label still gets the recommendation, labelled", async () => {
    create.mockResolvedValueOnce(final(Q8));
    const result = await askClaudeInChat("u1", [], "should I move my savings into stocks?", {
      ...options,
      advice: true,
      memory: "Card balance: $1,180.00.",
    });
    expect(result.kind).toBe("answer");
    expect(result.reply.body).toContain("start a broad index fund");
    // The label ("Demo advice: sample data, not financial advice") is drawn from this flag.
    expect(result.reply.refs.advice).toBe(true);
  });

  it("the same answer to a real account is not shown", async () => {
    create
      .mockResolvedValueOnce(final(Q8))
      .mockResolvedValueOnce(
        final("You owe $1,180.00 on a card. Its interest costs you money every month."),
      );
    const result = await askClaudeInChat("u1", [], "should I move my savings into stocks?", {
      ...options,
      memory: "Card balance: $1,180.00.",
    });
    expect(result.reply.body).not.toMatch(/index fund|Pay off the cards/i);
    expect(result.reply.refs.advice).toBeUndefined();
    // Claude was told why and asked again, once.
    expect(JSON.stringify(sent[1].at(-1))).toMatch(/facts and hedged estimates only|investing|buy/);
  });

  it("a real account is not told to move money; a hedged fact is shown", async () => {
    create
      .mockResolvedValueOnce(
        final("Moving $1,543.99 from checking to savings is a small first step."),
      )
      .mockResolvedValueOnce(
        final("You may be able to earn more on the $1,543.99 sitting in checking."),
      );
    const result = await askClaudeInChat("u1", [], "is my cash earning enough?", {
      ...options,
      memory: "Spare cash in checking: $1,543.99.",
    });
    expect(result.reply.body).toBe(
      "You may be able to earn more on the $1,543.99 sitting in checking.",
    );
  });

  it("no assumed rate goes into a sum: the calculator refuses one no tool gave", async () => {
    create
      .mockResolvedValueOnce(
        toolUse("calculate", { operation: "percent_of", basis: "cash", percent: 4, amount: 8010 }),
      )
      .mockResolvedValueOnce(final("I don't have a savings rate to work from."));
    await askClaudeInChat("u1", [], "what would 8010 earn?", {
      ...options,
      memory: "Idle cash: $8,010.00.",
    });
    expect(lastToolResult(1)).toMatch(/rates aren't in their numbers/);
    expect(lastToolResult(1)).toMatch(/cash_plan/);
  });
});
