import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AlpacaRailStatus } from "@/lib/connectors/alpaca/rail-status";
import { AlpacaRail, ago } from "./alpaca-rail";

// Alpaca's sandbox rail on /admin/connectors (spec step 302): its keys by name, each stream's last
// read, moves stuck or waiting, and transfers that didn't go through or came back.

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");

const rail: AlpacaRailStatus = {
  keys: [
    { name: "ALPACA_BROKER_KEY_ID", set: true },
    { name: "ALPACA_BROKER_SECRET_KEY", set: false },
  ],
  streams: [
    { stream: "accounts", readAt: null, minutesSinceRead: null, eventAt: null },
    {
      stream: "funding",
      readAt: new Date("2026-12-18T19:57:00Z"),
      minutesSinceRead: 3,
      eventAt: new Date("2026-12-18T19:50:00Z"),
    },
    {
      stream: "trades",
      readAt: new Date("2026-12-16T20:00:00Z"),
      minutesSinceRead: 3 * 24 * 60,
      eventAt: null,
    },
  ],
  stuck: 1,
  waiting: 2,
  bounced: [
    {
      id: "move_1",
      kind: "deposit",
      amountCents: 8412,
      status: "reversed",
      note: "The sandbox transfer came back after it went through.",
      at: new Date("2026-12-18T19:50:00Z"),
    },
  ],
};

describe("Alpaca's sandbox rail", () => {
  it("shows the keys by name, set or missing, and never a value", () => {
    const page = text(renderToStaticMarkup(<AlpacaRail rail={rail} />));
    expect(page).toContain("ALPACA_BROKER_KEY_ID set, ALPACA_BROKER_SECRET_KEY missing");
  });

  it("shows each stream's last read and last event, moves stuck or waiting, and what came back", () => {
    const page = text(renderToStaticMarkup(<AlpacaRail rail={rail} />));
    expect(page).toContain("accounts never read never");
    expect(page).toContain("funding 3 min ago");
    expect(page).toContain("trades 3 days ago never");
    expect(page).toContain("Stuck in running: 1. Waiting on Alpaca: 2.");
    expect(page).toContain(
      "move_1 deposit $84.12 reversed The sandbox transfer came back after it went through.",
    );
  });

  it("says so when nothing came back", () => {
    const page = text(renderToStaticMarkup(<AlpacaRail rail={{ ...rail, bounced: [] }} />));
    expect(page).toContain("No transfer failed or came back.");
  });

  it("puts a stream's age in words", () => {
    expect(ago(null)).toBe("never read");
    expect(ago(0)).toBe("0 min ago");
    expect(ago(59)).toBe("59 min ago");
    expect(ago(60)).toBe("1 h ago");
    expect(ago(47 * 60 + 59)).toBe("47 h ago");
    expect(ago(48 * 60)).toBe("2 days ago");
  });
});
