import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JANE_CASH_JOIN_LABEL, JANE_CASH_JOINED, JANE_CASH_NOTE } from "@/config/jane-cash";

// Spec step 298: /report, where every new link lands after the first scan, offers the Jane Cash
// waitlist in a small box like the trial feedback box, to every real person whose accounts Jane has
// read and who isn't on the list, idle cash or not. Not to a trial person (their page has the
// feedback box), nor while the first scan runs or with nothing read. Rendering only reads whether
// the person joined: it joins nobody, logs nothing and writes nothing.

const seeded = vi.hoisted(() => ({
  userId: "u1",
  findings: [] as Record<string, unknown>[],
  transactions: 120,
  detected: true,
  scanning: false,
  joined: false,
  writes: [] as string[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/report",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: seeded.userId, email: "a@example.com" }),
}));
// The person's tables as seeded; any write, to any table (jane_cash_waitlist included), is noted.
vi.mock("@/lib/db-scoped", () => {
  const WRITES = ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"];
  type Args = { where?: { status?: unknown; source?: string } };
  const reads: Record<string, Record<string, (args?: Args) => unknown>> = {
    // The open findings, then the ones whose steps the person started (none here).
    findings: {
      findMany: async (args) => (args?.where?.status === "in_progress" ? [] : seeded.findings),
    },
    // What's been read: uploads are counted apart, and none is short here.
    transactions: {
      aggregate: async (args) =>
        args?.where?.source === "csv"
          ? { _min: { date: null }, _max: { date: null } }
          : { _min: { date: new Date("2026-06-01") }, _max: { date: new Date("2026-12-10") } },
    },
    suggestions: { findMany: async () => [] },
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
vi.mock("@/lib/accounts", () => ({
  listAccountSummaries: async () =>
    seeded.transactions > 0
      ? [{ id: "acc1", name: "Everyday Checking", transactionCount: seeded.transactions }]
      : [],
}));
vi.mock("@/detection/engine", () => ({
  isFirstDetectionComplete: async () => seeded.detected,
  moneyFoundParts: async () => ({ cents: 29_400, onceCents: 0 }),
  yearlyFoundCents: (parts: { cents: number; onceCents: number }) => parts.cents - parts.onceCents,
}));
vi.mock("@/lib/scan", () => ({ scanInProgress: async () => seeded.scanning }));
vi.mock("@/lib/checkup", () => ({ loadCheckup: async () => [] }));
vi.mock("@/lib/today", () => ({
  todayOf: async () => "2026-12-18",
  timezoneOf: async () => "America/Chicago",
}));
vi.mock("@/lib/data-reach", () => ({ statementsReach: async () => "2026-12-10" }));
vi.mock("@/lib/unseen-cards", () => ({ unseenCardPaymentsMonthly: async () => null }));
vi.mock("@/profile/build", () => ({ monthsCovered: () => 6 }));
vi.mock("@/lib/card-text", () => ({
  explanationFor: (finding: { title: string }) => ({ title: finding.title }),
}));
vi.mock("@/lib/share-card", () => ({ cardFor: () => null }));
vi.mock("./share-button", () => ({ ShareButton: () => null }));
vi.mock("./checkup", () => ({ Checkup: () => null }));
vi.mock("./refresh-when-scanned", () => ({ RefreshWhenScanned: () => null }));
vi.mock("@/components/loading-bar", () => ({ LoadingBar: () => null }));
vi.mock("@/components/account-list", () => ({ AccountList: () => null }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null, PageLoading: () => null }));
vi.mock("@/components/view-tracker", () => ({ ViewTracker: () => null }));
// The trial feedback box, as a marker: it posts to a server action, which isn't this test's.
vi.mock("@/components/try-feedback-box", () => ({
  TryFeedbackBox: () => <form data-try-feedback="" />,
}));
vi.mock("@/lib/jane-cash/waitlist", () => ({
  joinJaneCashWaitlist: vi.fn(),
  onJaneCashWaitlist: vi.fn(async () => seeded.joined),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { logAudit } from "@/lib/audit";
import { track } from "@/lib/analytics";
import { joinJaneCashWaitlist, onJaneCashWaitlist } from "@/lib/jane-cash/waitlist";
import ReportPage from "./page";

// Findings as the detector writes them: idle cash, and a card charging interest.
const IDLE_CASH = {
  id: "f1",
  type: "idle_cash",
  title: "$8,400.00 more cash than 3 months of spending",
  annualSavingsCents: 29_400,
  evidence: { totalBalanceCents: 1_650_000, excessCents: 840_000 },
  explanation: null,
  explanationHash: null,
  confidence: "high",
};
const CARD_INTEREST = {
  id: "f2",
  type: "card_interest",
  title: "$371.00 in interest on Plaid credit card in the last 12 months",
  annualSavingsCents: 37_100,
  evidence: { charges: [] },
  explanation: null,
  explanationHash: null,
  confidence: "high",
};

// The page's content, rendered as the server would.
async function render(): Promise<string> {
  const props = {
    params: Promise.resolve({}),
    searchParams: Promise.resolve({}),
  } as Parameters<typeof ReportPage>[0];
  const shell = ReportPage(props) as ReactElement<{ children: ReactNode }>;
  const content = shell.props.children as ReactElement<Record<string, unknown>>;
  const body = await (content.type as (p: unknown) => Promise<ReactElement>)(content.props);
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
const said = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
const BOX = 'data-jane-cash-join=""';

// Rendering /report only reads: no join, no audit row, no event, no write.
function nothingSetOff() {
  expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalled();
  expect(seeded.writes).toEqual([]);
}

describe("the Jane Cash waitlist's box on /report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(seeded, {
      userId: "u1",
      findings: [],
      transactions: 120,
      detected: true,
      scanning: false,
      joined: false,
      writes: [],
    });
  });

  it.each([
    ["an idle-cash finding", [IDLE_CASH]],
    ["no idle-cash finding", [CARD_INTEREST]],
    ["nothing found at all", []],
  ])("is offered to a real person whose accounts Jane has read, with %s", async (_name, found) => {
    seeded.findings = found;
    const html = await render();
    const box = elementWith(html, BOX);
    expect(html.split(BOX)).toHaveLength(2);
    expect(said(box)).toContain(JANE_CASH_JOIN_LABEL);
    expect(said(box)).toContain(JANE_CASH_NOTE);
    expect(said(box)).not.toContain(JANE_CASH_JOINED);
    // A box of its own, like the trial feedback box, and the one button in it.
    expect(box).toMatch(/^<div data-jane-cash-join="" class="[^"]*\bborder\b[^"]*\bp-4\b/);
    expect([...box.matchAll(/<button\b/g)]).toHaveLength(1);
    expect(html).not.toContain("data-try-feedback");
    expect(onJaneCashWaitlist).toHaveBeenCalledTimes(1);
    expect(onJaneCashWaitlist).toHaveBeenCalledWith("u1");
    nothingSetOff();
  });

  it("sits where the trial feedback box does: under the report, above the accounts read", async () => {
    seeded.findings = [IDLE_CASH, CARD_INTEREST];
    const html = await render();
    expect(html.indexOf(BOX)).toBeGreaterThan(html.lastIndexOf("</section>"));
    expect(html.indexOf(BOX)).toBeLessThan(html.indexOf("Accounts we read"));
    // Never inside the list of findings, beside a finding's figures.
    expect(elementWith(html, 'aria-label="What matters now"')).not.toContain(BOX);
  });

  it("isn't there for someone already on the list", async () => {
    seeded.findings = [IDLE_CASH];
    seeded.joined = true;
    const html = await render();
    expect(html).not.toContain(BOX);
    expect(html).not.toContain(JANE_CASH_JOIN_LABEL);
    expect(said(html)).not.toContain(JANE_CASH_JOINED);
    expect(onJaneCashWaitlist).toHaveBeenCalledWith("u1");
    nothingSetOff();
  });

  it.each(["trial_0123456789abcdef", "trial_own_0123456789abcdef"])(
    "isn't offered to a trial person (%s), who has the feedback box, and reads nothing about the list",
    async (id) => {
      seeded.userId = id;
      seeded.findings = [IDLE_CASH];
      const html = await render();
      expect(html).toContain("data-try-feedback");
      expect(html).not.toContain(BOX);
      expect(html).not.toContain(JANE_CASH_JOIN_LABEL);
      expect(onJaneCashWaitlist).not.toHaveBeenCalled();
      nothingSetOff();
    },
  );

  it("isn't there while the first scan runs, or with nothing read yet", async () => {
    for (const setUp of [
      () => (seeded.scanning = true),
      () => (seeded.detected = false),
      () => (seeded.transactions = 0),
    ]) {
      Object.assign(seeded, { findings: [IDLE_CASH], transactions: 120, detected: true });
      seeded.scanning = false;
      setUp();
      const html = await render();
      expect(html).not.toContain(BOX);
      expect(html).not.toContain(JANE_CASH_JOIN_LABEL);
    }
    expect(onJaneCashWaitlist).not.toHaveBeenCalled();
    nothingSetOff();
  });
});
