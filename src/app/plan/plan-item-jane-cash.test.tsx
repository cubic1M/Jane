import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JANE_CASH_JOIN_LABEL, JANE_CASH_JOINED, JANE_CASH_NOTE } from "@/config/jane-cash";
import { PLAN_OPTIONS } from "@/config/plan";

// Spec step 298: an idle-cash plan item offers the Jane Cash waitlist on its own line under its
// buttons: under "Show me how" on a real account, which still has no Yes or No and says nothing of
// "our team", and after the form on the demo bank, outside Yes, No and Change. /plan reads once
// whether the person joined and writes nothing about it.

const seeded = vi.hoisted(() => ({
  items: [] as unknown[],
  concierge: false,
  joined: false,
  writes: [] as string[],
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: "u1", email: "a@example.com" }),
}));
// One account, so the plan shows; any write, to any table, is noted.
vi.mock("@/lib/db-scoped", () => {
  const WRITES = ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"];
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
            : name === "accounts" && op === "count"
              ? async () => 1
              : async () => {
                  throw new Error(`no seeded ${name}.${op}`);
                },
      },
    );
  return {
    scopedDb: async () =>
      new Proxy({}, { get: (_, name: string) => (name === "then" ? undefined : table(name)) }),
  };
});
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  planFor: async () => seeded.items,
}));
vi.mock("@/lib/concierge-mode", () => ({ conciergeMode: async () => seeded.concierge }));
vi.mock("@/lib/standing-rules", () => ({ recentRuleApprovals: async () => [] }));
vi.mock("@/lib/proposals", () => ({
  refreshProposals: async () => undefined,
  openProposals: async () => [],
  recentAutoCategories: async () => [],
}));
vi.mock("@/lib/autopilot", () => ({ autopilotOf: async () => "ask" }));
vi.mock("@/lib/year-plan", () => ({ loadYearPlan: async () => null }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null, PageLoading: () => null }));
vi.mock("@/components/view-tracker", () => ({ ViewTracker: () => null }));
vi.mock("@/components/autopilot-chooser", () => ({ AutopilotChooser: () => null }));
vi.mock("./yes-to-all", () => ({ YesToAll: () => null }));
vi.mock("./rule-approvals", () => ({ RuleApprovals: () => null }));
vi.mock("./setup-item", () => ({ SetupItem: () => null }));
vi.mock("./use-all", () => ({ UseAllSuggestions: () => null }));
vi.mock("./year-plan-section", () => ({ YearPlanSection: () => null }));
vi.mock("./actions", () => ({ answerItem: vi.fn(), revertItem: vi.fn() }));
vi.mock("@/lib/jane-cash/waitlist", () => ({
  joinJaneCashWaitlist: vi.fn(),
  onJaneCashWaitlist: vi.fn(async () => seeded.joined),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { logAudit } from "@/lib/audit";
import { track } from "@/lib/analytics";
import { buildCard, cardHash } from "@/lib/cards";
import { selfServe } from "@/lib/diy";
import { joinJaneCashWaitlist, onJaneCashWaitlist } from "@/lib/jane-cash/waitlist";
import { savingsLine } from "@/lib/savings-text";
import PlanPage from "./page";
import { PlanItem, type PlanItemView } from "./plan-item";

// An idle-cash finding as the detector writes it (src/detection/rules/idle-cash.ts); its title
// carries the cash's dollar figure.
const IDLE_CASH = {
  id: "f1",
  type: "idle_cash" as const,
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
};
const CARD_INTEREST = {
  id: "f2",
  type: "card_interest" as const,
  title: "$371.00 in interest on Plaid credit card in the last 12 months",
  annualSavingsCents: 37_100,
  evidence: { charges: [] },
  explanation: null,
  explanationHash: null,
};

// The plan's item for a finding, as planFor makes it.
const planItem = (finding: typeof IDLE_CASH | typeof CARD_INTEREST) => {
  const card = buildCard(finding, null);
  return {
    card,
    cardHash: cardHash(card),
    urgent: false,
    options: PLAN_OPTIONS[card.actionType],
    preselected: true,
    countedElsewhere: false,
  };
};
// The idle-cash item as /plan shows it on a real account.
const idleView = (extra: Partial<PlanItemView> = {}): PlanItemView => {
  const { card, cardHash: hash, options } = planItem(IDLE_CASH);
  return {
    findingId: card.findingId,
    cardHash: hash,
    actionType: card.actionType,
    title: card.title,
    whatChanges: selfServe(card).whatChanges,
    savings: savingsLine(card.findingType, card.annualSavingsCents),
    urgent: false,
    options,
    ...extra,
  };
};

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
// Each button, or each link, by its name: its words, screen-reader-only ones included.
const named = (html: string, tag: "button" | "a") =>
  [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) =>
    said(m[1]).replace(/\s+/g, " ").trim(),
  );
const JOIN = 'data-jane-cash-join=""';

describe("the Jane Cash waitlist on an idle-cash plan item", () => {
  it("on a real account: Show me how, then the join on its own line, and no Yes or No", () => {
    const html = renderToStaticMarkup(
      <PlanItem item={idleView({ janeCash: { joined: false } })} readOnly />,
    );
    const join = elementWith(html, JOIN);
    expect(named(html, "a")).toContain(`Show me how : ${IDLE_CASH.title}`);
    // The join is the item's one button: no Yes or No beside "Show me how".
    expect(named(html, "button")).toEqual([JANE_CASH_JOIN_LABEL]);
    expect(said(join)).toContain(JANE_CASH_NOTE);
    // Under the item's buttons, not among them.
    expect(elementWith(html, 'class="flex flex-wrap gap-2"')).toContain("Show me how");
    expect(elementWith(html, 'class="flex flex-wrap gap-2"')).not.toContain(JOIN);
    expect(html.endsWith(`${join}</li>`)).toBe(true);
    expect(said(html)).not.toMatch(/our team/i);
  });

  it("on the demo bank: after the form, outside Yes, No and Change", () => {
    const html = renderToStaticMarkup(
      <PlanItem item={idleView({ janeCash: { joined: false } })} />,
    );
    const form = elementWith(html, "<form");
    expect(named(form, "button").map((n) => n.split(" :")[0])).toEqual(["Yes", "No", "Change"]);
    expect(form).not.toContain(JANE_CASH_JOIN_LABEL);
    expect(elementWith(html, "data-plan-choices")).not.toContain(JANE_CASH_JOIN_LABEL);
    expect(html.endsWith(`${elementWith(html, JOIN)}</li>`)).toBe(true);
    expect(html.indexOf(JOIN)).toBeGreaterThan(html.indexOf("</form>"));
  });

  it("names the join by its label alone, though the item's title has a dollar figure", () => {
    const html = renderToStaticMarkup(
      <PlanItem item={idleView({ janeCash: { joined: false } })} readOnly />,
    );
    expect(IDLE_CASH.title).toContain("$");
    const [join] = named(elementWith(html, JOIN), "button");
    expect(join).toBe(JANE_CASH_JOIN_LABEL);
    expect(join).not.toContain("$");
  });

  it("shows the joined line, and no button, once the person is on the list", () => {
    const html = renderToStaticMarkup(
      <PlanItem item={idleView({ janeCash: { joined: true } })} readOnly />,
    );
    const join = elementWith(html, JOIN);
    expect(said(join)).toContain(JANE_CASH_JOINED);
    expect(named(html, "button")).toEqual([]);
    expect(join).not.toContain('role="status"');
  });

  it("isn't on an item without it, in either mode", () => {
    for (const readOnly of [true, false]) {
      const html = renderToStaticMarkup(<PlanItem item={idleView()} readOnly={readOnly} />);
      expect(html).not.toContain(JOIN);
      expect(html).not.toContain(JANE_CASH_JOIN_LABEL);
    }
  });
});

describe("/plan and the Jane Cash waitlist", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(seeded, { items: [], concierge: false, joined: false, writes: [] });
  });

  // The page's Plan, rendered as the server would.
  async function render(): Promise<string> {
    const props = {
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    } as Parameters<typeof PlanPage>[0];
    const page = PlanPage(props) as ReactElement<{ children: ReactNode }>;
    const plan = page.props.children as ReactElement<Record<string, unknown>>;
    if (!isValidElement(plan) || typeof plan.type !== "function") throw new Error("no plan");
    return renderToStaticMarkup(
      await (plan.type as (p: unknown) => Promise<ReactElement>)(plan.props),
    );
  }

  it("reads once whether the person joined, and gives the join to the idle-cash item only", async () => {
    seeded.items = [planItem(IDLE_CASH), planItem(CARD_INTEREST)];
    for (const joined of [false, true]) {
      vi.clearAllMocks();
      seeded.joined = joined;
      const html = await render();
      expect(onJaneCashWaitlist).toHaveBeenCalledTimes(1);
      expect(onJaneCashWaitlist).toHaveBeenCalledWith("u1");
      const idle = elementWith(html, 'data-plan-item="f1"');
      expect(said(idle)).toContain(joined ? JANE_CASH_JOINED : JANE_CASH_JOIN_LABEL);
      expect(elementWith(html, 'data-plan-item="f2"')).not.toContain(JOIN);
      expect(html.split(JOIN)).toHaveLength(2);
    }
  });

  it("reads nothing about the list when no idle-cash item shows", async () => {
    seeded.items = [planItem(CARD_INTEREST)];
    const html = await render();
    expect(onJaneCashWaitlist).not.toHaveBeenCalled();
    expect(html).not.toContain(JOIN);
  });

  it("joins nobody and writes no list row when it renders, on either kind of account", async () => {
    seeded.items = [planItem(IDLE_CASH), planItem(CARD_INTEREST)];
    for (const concierge of [false, true]) {
      seeded.concierge = concierge;
      expect(await render()).toContain(JANE_CASH_JOIN_LABEL);
    }
    expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(seeded.writes).toEqual([]);
  });
});
