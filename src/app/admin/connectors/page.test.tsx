import { prerenderToNodeStream } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

// /admin/connectors (spec steps 309 and 302): the page shows Alpaca's sandbox rail as
// connectorStatus loads it, beside the adapters, the AI grants and the moves stuck in running, and
// each view goes on the audit log. What the rail holds is src/lib/connectors/alpaca/rail-status.ts's
// (events.integration.test.ts); how it reads is ./alpaca-rail.test.tsx's.

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/connectors/status", () => ({ connectorStatus: vi.fn() }));
vi.mock("@/lib/connectors/stuck", () => ({ stuckActions: vi.fn() }));
vi.mock("./actions", () => ({ markStuckAction: vi.fn() }));

import { logAudit } from "@/lib/audit";
import { connectorStatus, type ConnectorStatusView } from "@/lib/connectors/status";
import { stuckActions } from "@/lib/connectors/stuck";
import { requireAdmin } from "@/lib/session";
import ConnectorsAdminPage from "./page";

const admin = { id: "adm", role: "admin", email: "f@jane.test" } as never;

const view: ConnectorStatusView = {
  adapters: [],
  grants: [],
  alpaca: {
    keys: [
      { name: "ALPACA_BROKER_KEY_ID", set: true },
      { name: "ALPACA_BROKER_SECRET_KEY", set: false },
    ],
    streams: [
      { stream: "accounts", readAt: null, minutesSinceRead: null, eventAt: null },
      { stream: "funding", readAt: null, minutesSinceRead: 4, eventAt: null },
      { stream: "trades", readAt: null, minutesSinceRead: null, eventAt: null },
    ],
    stuck: 2,
    waiting: 3,
    bounced: [],
  },
};

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");

// The whole page, its streamed section included.
async function page(): Promise<string> {
  const { prelude } = await prerenderToNodeStream(<ConnectorsAdminPage />);
  let out = "";
  for await (const chunk of prelude) out += chunk;
  return out;
}

describe("/admin/connectors", () => {
  it("shows Alpaca's sandbox rail as connectorStatus loads it, and logs the view", async () => {
    vi.mocked(requireAdmin).mockResolvedValue(admin);
    vi.mocked(connectorStatus).mockResolvedValue(view);
    vi.mocked(stuckActions).mockResolvedValue([]);
    const html = await page();
    const shown = text(html);
    expect(html).toContain("data-alpaca-rail");
    expect(shown).toContain("Alpaca's sandbox");
    expect(shown).toContain("ALPACA_BROKER_KEY_ID set, ALPACA_BROKER_SECRET_KEY missing");
    expect(shown).toContain("funding 4 min ago");
    // A streamed render marks where text meets a number, read here as a space.
    expect(shown).toMatch(/Stuck in running: 2 ?\. Waiting on Alpaca: 3 ?\./);
    expect(shown).toContain("No transfer failed or came back.");
    expect(logAudit).toHaveBeenCalledWith(
      { type: "admin", id: "adm" },
      "admin_viewed_connectors",
      null,
      {},
    );
  });
});
