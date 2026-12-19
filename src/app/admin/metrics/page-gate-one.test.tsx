import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/metrics-sql", () => ({ loadMetrics: vi.fn() }));
vi.mock("@/lib/beta-metrics", () => ({ loadBetaMetrics: vi.fn() }));
vi.mock("@/lib/share-invites", () => ({ inviteFunnel: vi.fn() }));
vi.mock("@/lib/gate-one-sql", () => ({ loadGateOne: vi.fn() }));
vi.mock("../admin-nav", () => ({ AdminNav: () => null }));
vi.mock("./actions", () => ({ saveOwnAiAnswers: vi.fn() }));

import type { BetaMetrics } from "@/lib/beta-metrics";
import { loadBetaMetrics } from "@/lib/beta-metrics";
import { loadGateOne } from "@/lib/gate-one-sql";
import { GATE_ONE_UNSET } from "@/lib/gate-one-words";
import { loadMetrics } from "@/lib/metrics-sql";
import { requireAdmin } from "@/lib/session";
import { inviteFunnel } from "@/lib/share-invites";
import MetricsPage from "./page";

// The Gate 1 block on /admin/metrics (spec step 299): on the page the team already has, which stays
// admin-only and audited (loadMetrics writes admin_viewed_metrics for the admin), out of the
// browser's memory, and with the Closed beta rows' names as they were (e2e/upload.spec.ts).

const ADMIN = { id: "admin-1", email: "admin@example.com", role: "admin" };
const BETA: BetaMetrics = {
  invited: 0,
  signedUp: 0,
  uploaded: { users: 0, accounts: 0 },
  linked: { users: 0, accounts: 0 },
  withFinding: 0,
  found: { users: 0, totalCents: 0, medianCents: null },
  acted: 0,
  verified: { users: 0, cents: 0 },
};

// The page's content: main > Suspense > the async component that checks the admin and loads.
async function renderContent(): Promise<string> {
  const page = MetricsPage() as ReactElement<{
    children: ReactElement<{ children: ReactElement }>;
  }>;
  const content = page.props.children.props.children;
  const run = content.type as () => Promise<ReactElement>;
  return renderToStaticMarkup(await run());
}

describe("the metrics page with Gate 1", () => {
  beforeEach(() => {
    vi.mocked(requireAdmin).mockResolvedValue(ADMIN as never);
    vi.mocked(loadMetrics).mockResolvedValue({ windows: [], automateNext: [] } as never);
    vi.mocked(loadBetaMetrics).mockResolvedValue(BETA);
    vi.mocked(inviteFunnel).mockResolvedValue({ sent: 0, opened: 0, joined: 0 });
    vi.mocked(loadGateOne).mockResolvedValue({ kind: "unset" });
  });

  it("loads nothing for someone who isn't an admin", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("NEXT_HTTP_ERROR_FALLBACK;404"));
    await expect(renderContent()).rejects.toThrow("404");
    expect(loadMetrics).not.toHaveBeenCalled();
    expect(loadGateOne).not.toHaveBeenCalled();
  });

  it("puts the Gate 1 block first, and the view is audited for the admin as before", async () => {
    const html = await renderContent();
    expect(loadMetrics).toHaveBeenCalledWith(ADMIN, [7, 30]);
    expect(loadGateOne).toHaveBeenCalledTimes(1);
    const gate = html.indexOf("data-gate-one");
    expect(gate).toBeGreaterThan(html.indexOf("<h1"));
    expect(gate).toBeLessThan(html.indexOf("data-beta-metrics"));
    expect(html).toContain(GATE_ONE_UNSET);
  });

  it("keeps the Closed beta rows' names", async () => {
    const html = await renderContent();
    for (const name of [
      "Invited (redeemed a code)",
      "Share links: sent, opened, joined",
      "Signed up",
      "Added accounts by upload",
      "Linked accounts with Plaid",
      "People with at least one finding",
      "Found, total per year",
      "Found, median per person per year",
      "People who acted on at least one card",
      "Verified savings so far",
    ]) {
      expect(html).toContain(name);
    }
  });

  it("is never kept in the browser's memory", () => {
    const source = readFileSync(join(__dirname, "page.tsx"), "utf8");
    expect(source).toMatch(/^export const unstable_dynamicStaleTime = 0;$/m);
  });
});
