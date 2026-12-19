import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JANE_CASH_JOIN_LABEL, JANE_CASH_JOINED, JANE_CASH_NOTE } from "@/config/jane-cash";

// Spec step 298: an idle-cash card (/report/[findingId]) offers the Jane Cash waitlist, whether it
// shows the best option, the plain buttons, the steps once answered or "You chose …". The join sits
// at the foot of the card, away from the best option's rates and never among the card's answers; a
// real account keeps "Show me how" and hears nothing of "our team". Rendering only reads whether the
// person joined: it joins nobody and writes nothing.

const seeded = vi.hoisted(() => ({
  finding: null as Record<string, unknown> | null,
  concierge: false,
  comparison: null as unknown,
  diyDecision: null as unknown,
  answer: null as unknown,
  joined: false,
  writes: [] as string[],
  hashes: [] as string[],
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  usePathname: () => "/report/f1",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: "u1", email: "a@example.com", timezone: "America/Chicago" }),
}));
// The person's tables as seeded. Any write, to any table (jane_cash_waitlist included), is noted:
// the finding is seeded as already shown, so the page has nothing of its own to mark either.
vi.mock("@/lib/db-scoped", () => {
  const WRITES = ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"];
  const reads: Record<
    string,
    Record<string, (args?: { where?: { choice?: string } }) => unknown>
  > = {
    findings: { findFirst: async () => seeded.finding, count: async () => 1 },
    // The do-it-yourself answer is asked for by its choice; the latest answer isn't.
    decisions: {
      findFirst: async (args) =>
        args?.where?.choice === "diy" ? seeded.diyDecision : seeded.answer,
    },
  };
  const table = (name: string) =>
    new Proxy(
      {},
      {
        get: (_, op: string) =>
          WRITES.includes(op)
            ? async () => {
                seeded.writes.push(`${name}.${op}`);
                return { count: 0 };
              }
            : (reads[name]?.[op] ??
              (async () => {
                throw new Error(`no seeded ${name}.${op}`);
              })),
      },
    );
  return {
    scopedDb: async () =>
      new Proxy({}, { get: (_, name: string) => (name === "then" ? undefined : table(name)) }),
  };
});
vi.mock("@/lib/referrals", () => ({ partnerForUser: async () => null }));
vi.mock("@/lib/concierge-mode", () => ({ conciergeMode: async () => seeded.concierge }));
vi.mock("@/lib/compare", () => ({ comparisonFor: async () => seeded.comparison }));
vi.mock("@/lib/merchants", () => ({
  companyFacts: async () => ({ merchant: null, outcome: null }),
  cancelsFromOwnAccountOnly: () => false,
}));
vi.mock("@/lib/finding-sures", () => ({
  findingSureFacts: async () => ({ sures: {}, months: 12 }),
}));
vi.mock("@/lib/report-state", () => ({
  findingSure: () => ({ percent: 90, reason: "12 months of balances" }),
}));
vi.mock("@/lib/jane-agent/messages", () => ({
  CHOICE_WORDS: { yes: "Yes", no: "No", diy: "I'll do it myself" },
}));
vi.mock("@/components/view-tracker", () => ({ ViewTracker: () => null }));
vi.mock("@/lib/offered-card", () => ({ offeredCard: async () => null }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null, PageLoading: () => null }));
vi.mock("@/lib/jane-cash/waitlist", () => ({
  joinJaneCashWaitlist: vi.fn(),
  onJaneCashWaitlist: vi.fn(async () => seeded.joined),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// The card's own buttons, as they are, with the hash each is given noted.
vi.mock("./decision-buttons", async (importOriginal) => {
  const real = await importOriginal<typeof import("./decision-buttons")>();
  return {
    DecisionButtons: (props: Parameters<typeof real.DecisionButtons>[0]) => {
      seeded.hashes.push(props.cardHash);
      return real.DecisionButtons(props);
    },
  };
});

import { logAudit } from "@/lib/audit";
import { track } from "@/lib/analytics";
import { buildCard, cardHash } from "@/lib/cards";
import { joinJaneCashWaitlist, onJaneCashWaitlist } from "@/lib/jane-cash/waitlist";
import CardPage from "./page";

// An idle-cash finding as the detector writes it (src/detection/rules/idle-cash.ts), already shown.
const IDLE_CASH = {
  id: "f1",
  type: "idle_cash",
  title: "$8,400.00 more cash than 3 months of spending",
  annualSavingsCents: 29_400,
  evidence: {
    accounts: [{ id: "acc1", name: "Everyday Checking", balanceCents: 1_650_000 }],
    totalBalanceCents: 1_650_000,
    averageMonthlySpendingCents: 270_000,
    cushionCents: 810_000,
    setAsideCents: 0,
    excessCents: 840_000,
    referenceRateBps: 400,
    assumedCurrentRateBps: 50,
  },
  explanation: null,
  explanationHash: null,
  status: "shown",
  confidence: "high",
};

const savingsOption = (id: string, name: string, apyBps: number) => ({
  id,
  kind: "savings",
  category: null,
  merchantKey: null,
  provider: name,
  name,
  monthlyCents: null,
  apyBps,
  contractMonths: 0,
  oneTimeFeeCents: 0,
  minimumBalanceCents: 0,
  includes: null,
  givesUp: null,
  signUpUrl: "https://example.com/open",
  sourceUrl: "https://example.com/rates",
  checkedAt: "2026-12-01",
  demo: false,
});
// The best option for that cash, with another bank's rate as the runner-up.
const COMPARISON = {
  current: { kind: "savings", amountCents: 840_000, currentRateBps: 50 },
  currentYearCents: 4_200,
  pick: {
    option: savingsOption("o1", "Example Savings", 400),
    firstYearCents: 33_600,
    savingCents: 29_400,
    notes: [],
  },
  runnersUp: [
    {
      option: savingsOption("o2", "Other Savings", 375),
      firstYearCents: 31_500,
      savingCents: 27_300,
      notes: [],
    },
  ],
  why: "It pays the most on your extra cash.",
};

// The card's states on a real account, from open to answered.
const STATES = {
  "best option": () => {
    seeded.comparison = COMPARISON;
  },
  "plain buttons": () => {},
  steps: () => {
    seeded.finding = { ...IDLE_CASH, status: "in_progress" };
    seeded.diyDecision = { id: "d1", diyDoneAt: null, options: null };
    seeded.answer = { choice: "diy", source: "card" };
  },
  "you chose": () => {
    seeded.finding = { ...IDLE_CASH, status: "declined" };
    seeded.answer = { choice: "no", source: "card" };
  },
} as const;

// The page's Suspense child, rendered as the server would.
async function render(): Promise<string> {
  const props = {
    params: Promise.resolve({ findingId: "f1" }),
    searchParams: Promise.resolve({}),
  } as Parameters<typeof CardPage>[0];
  const main = CardPage(props) as ReactElement<{ children: ReactNode }>;
  const suspense = main.props.children as ReactElement<{ children: ReactNode }>;
  const card = suspense.props.children as ReactElement<Record<string, unknown>>;
  if (!isValidElement(card) || typeof card.type !== "function") throw new Error("no card");
  const body = await (card.type as (p: unknown) => Promise<ReactElement>)(card.props);
  return renderToStaticMarkup(body);
}

// The element whose opening tag holds `marker`, through its closing tag ("" when there's none).
function elementWith(html: string, marker: string): string {
  const at = html.indexOf(marker);
  if (at === -1) return "";
  const start = html.lastIndexOf("<", at);
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))![1];
  const tags = new RegExp(`<${tag}[\\s>]|</${tag}>`, "g");
  tags.lastIndex = start;
  let depth = 0;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + m[0].length);
  }
  throw new Error(`<${tag}> isn't closed`);
}
// What a page says, tags dropped.
const said = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
// Each button by its name: its words, screen-reader-only ones included.
const buttonNames = (html: string) =>
  [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) =>
    said(m[1]).replace(/\s+/g, " ").trim(),
  );
const JOIN = 'data-jane-cash-join=""';

describe("the Jane Cash waitlist on an idle-cash card", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(seeded, {
      finding: IDLE_CASH,
      concierge: false,
      comparison: null,
      diyDecision: null,
      answer: null,
      joined: false,
      writes: [],
      hashes: [],
    });
  });

  it.each(Object.keys(STATES) as (keyof typeof STATES)[])(
    "on a real account, closes the card in the %s state",
    async (state) => {
      STATES[state]();
      const html = await render();
      const join = elementWith(html, JOIN);
      // One join, the card's last block, after the answer whatever it is.
      expect(html.split(JOIN)).toHaveLength(2);
      expect(elementWith(html, "<article").endsWith(`${join}</article>`)).toBe(true);
      expect(buttonNames(join)).toEqual([JANE_CASH_JOIN_LABEL]);
      expect(said(join)).toContain(JANE_CASH_NOTE);
      // The card's own answer is still there, as a real account has it.
      const names = buttonNames(html);
      if (state === "best option") {
        expect(html).toContain("The best option for you");
        expect(names.some((n) => n.startsWith("Show me how"))).toBe(true);
      }
      if (state === "plain buttons") expect(names).toContain("Show me how");
      if (state === "steps") expect(html).toContain("Doing it yourself");
      if (state === "you chose") expect(said(html)).toContain("You chose: No.");
      expect(names).not.toContain("Yes, do this for me");
      expect(said(html)).not.toMatch(/our team/i);
      // Reading whether they joined is all the page does about it.
      expect(onJaneCashWaitlist).toHaveBeenCalledTimes(1);
      expect(onJaneCashWaitlist).toHaveBeenCalledWith("u1");
      expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
      expect(track).not.toHaveBeenCalled();
      expect(seeded.writes).toEqual([]);
    },
  );

  it("is never one of the best option's choices or the card's own buttons", async () => {
    seeded.comparison = COMPARISON;
    const html = await render();
    expect(elementWith(html, 'aria-labelledby="best-option"')).not.toBe("");
    for (const answers of ["<fieldset", 'aria-labelledby="best-option"', "data-decision-buttons"]) {
      expect(elementWith(html, answers)).not.toContain(JANE_CASH_JOIN_LABEL);
    }
    // Below the rates and what's said about them, not beside them.
    expect(html.indexOf(JOIN)).toBeGreaterThan(html.lastIndexOf("APY"));
    expect(html.indexOf(JOIN)).toBeGreaterThan(html.indexOf("Why we think so"));
  });

  it("leaves the card's buttons and its hash as they were, joined or not", async () => {
    const buttons: string[] = [];
    for (const joined of [false, true]) {
      seeded.joined = joined;
      buttons.push(elementWith(await render(), "data-decision-buttons"));
    }
    expect(buttons[0]).not.toBe("");
    expect(buttons[1]).toBe(buttons[0]);
    expect(seeded.hashes).toEqual([
      cardHash(buildCard(IDLE_CASH as never, null)),
      cardHash(buildCard(IDLE_CASH as never, null)),
    ]);
  });

  it("shows the joined line, and no button, once the person is on the list", async () => {
    seeded.joined = true;
    const join = elementWith(await render(), JOIN);
    expect(said(join)).toContain(JANE_CASH_JOINED);
    expect(buttonNames(join)).toEqual([]);
    // Made on the server after the tap that joined: nothing to announce.
    expect(join).not.toContain('role="status"');
  });

  it("on the demo bank, sits after Yes, No and the do-it-yourself link, outside them", async () => {
    seeded.concierge = true;
    const html = await render();
    expect(buttonNames(html)).toEqual([
      "Yes, do this for me",
      "No thanks",
      "I'll do it myself: show me how",
      JANE_CASH_JOIN_LABEL,
    ]);
    expect(elementWith(html, "data-decision-buttons")).not.toContain(JANE_CASH_JOIN_LABEL);
    expect(elementWith(html, "<article").endsWith(`${elementWith(html, JOIN)}</article>`)).toBe(
      true,
    );
  });

  it("isn't on a card that isn't idle cash, which reads nothing about the list", async () => {
    seeded.finding = {
      id: "f1",
      type: "card_interest",
      title: "$371.00 in interest on Plaid credit card in the last 12 months",
      annualSavingsCents: 37_100,
      evidence: { charges: [] },
      explanation: null,
      explanationHash: null,
      status: "shown",
      confidence: "high",
    };
    const html = await render();
    expect(html).not.toContain(JOIN);
    expect(html).not.toContain(JANE_CASH_JOIN_LABEL);
    expect(onJaneCashWaitlist).not.toHaveBeenCalled();
    expect(seeded.writes).toEqual([]);
  });
});
