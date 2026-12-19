import { describe, expect, it } from "vitest";
import type { ConnectorStatus } from "../pipeline";
import { BadRequest } from "../types";
import { eventsOf, sse } from "./__fixtures__";
import {
  StreamLines,
  accountMeaning,
  bankMeaning,
  sweepMeaning,
  tradeMeaning,
  transferMeaning,
} from "./events";
import { SWEEP_NAME, tierFor } from "./sweep";

// Reading Alpaca's event streams (spec step 302): Server-Sent Events however the bytes are cut, a
// stream's warnings, and what each status means for a move as it stands. Then which of Alpaca's
// tiers the sweep enrolls in.

const readAll = (text: string, size: number) => {
  const lines = new StreamLines();
  const items = [];
  for (let i = 0; i < text.length; i += size) items.push(...lines.push(text.slice(i, i + size)));
  return [...items, ...lines.end()];
};

describe("a stream's lines", () => {
  it("reads every event however the bytes were cut", () => {
    const events = eventsOf("events-trades");
    const text = sse(events, { before: ": heartbeat\n\n", after: ":heartbeat\n" });
    for (const size of [1, 2, 7, 64, text.length]) {
      const items = readAll(text, size);
      expect(items, `cut every ${size}`).toEqual(events.map((json) => ({ kind: "event", json })));
    }
  });

  it("reads Windows line ends, data split over lines and bare JSON lines", () => {
    const lines = new StreamLines();
    expect(lines.push('data: {"a":\r\ndata: 1}\r\n\r\n')).toEqual([
      { kind: "event", json: { a: 1 } },
    ]);
    expect(lines.push('{"b":2}\n')).toEqual([{ kind: "event", json: { b: 2 } }]);
    expect(lines.push("event: x\nid: 1\nretry: 5\n\n")).toEqual([]);
    expect(lines.push("data: not json\n\n")).toEqual([]);
    expect(lines.push('data: {"c":3}')).toEqual([]);
    expect(lines.end()).toEqual([{ kind: "event", json: { c: 3 } }]);
  });

  it("says when Alpaca dropped events or hit an error", () => {
    const lines = new StreamLines();
    expect(lines.push(": you are reading too slowly, dropped 10000 messages\n")).toEqual([
      { kind: "dropped" },
    ]);
    expect(lines.push(": internal server error\n")).toEqual([{ kind: "error" }]);
    expect(lines.push(": heartbeat\n")).toEqual([]);
  });
});

const ALL: ConnectorStatus[] = ["partner_pending", "succeeded", "handed_off", "failed"];

describe("what an event means for a move", () => {
  it("the test account: approved is done, rejected fails or undoes, closed undoes", () => {
    expect(accountMeaning("APPROVED", "partner_pending")?.outcome).toBe("done");
    expect(accountMeaning("ACTIVE", "partner_pending")?.outcome).toBe("done");
    expect(accountMeaning("REJECTED", "partner_pending")?.outcome).toBe("failed");
    expect(accountMeaning("REJECTED", "succeeded")?.outcome).toBe("undone");
    expect(accountMeaning("ACCOUNT_CLOSED", "succeeded")?.outcome).toBe("undone");
    expect(accountMeaning("ACTION_REQUIRED", "partner_pending")?.outcome).toBe("info");
    expect(accountMeaning("SUBMITTED", "partner_pending")?.outcome).toBe("info");
    expect(accountMeaning("", "partner_pending")).toBeNull();
  });

  it("the test bank link: approved is done, rejected fails or undoes, canceled undoes", () => {
    expect(bankMeaning("APPROVED", "partner_pending")?.outcome).toBe("done");
    expect(bankMeaning("REJECTED", "partner_pending")?.outcome).toBe("failed");
    expect(bankMeaning("REJECTED", "succeeded")?.outcome).toBe("undone");
    expect(bankMeaning("CANCELED", "succeeded")?.outcome).toBe("undone");
    expect(bankMeaning("QUEUED", "partner_pending")?.outcome).toBe("info");
  });

  it("a transfer: COMPLETE settles, REJECTED fails, RETURNED fails while waiting and reverses once done", () => {
    for (const status of ALL) {
      expect(transferMeaning("COMPLETE", status)?.outcome).toBe("done");
      expect(transferMeaning("REJECTED", status)?.outcome).toBe("failed");
      expect(transferMeaning("CANCELED", status)?.outcome).toBe("failed");
      expect(transferMeaning("EXPIRED", status)?.outcome).toBe("failed");
    }
    expect(transferMeaning("RETURNED", "partner_pending")?.outcome).toBe("failed");
    expect(transferMeaning("RETURNED", "succeeded")?.outcome).toBe("reversed");
    expect(transferMeaning("QUEUED", "partner_pending")?.outcome).toBe("info");
    expect(transferMeaning("SENT_TO_CLEARING", "partner_pending")?.outcome).toBe("info");
  });

  it("an order: a fill is done; rejected, canceled and expired fail; the rest is news", () => {
    expect(tradeMeaning("fill")?.outcome).toBe("done");
    for (const event of ["rejected", "canceled", "expired"]) {
      expect(tradeMeaning(event)?.outcome).toBe("failed");
    }
    for (const event of ["new", "accepted", "partial_fill", "pending_new"]) {
      expect(tradeMeaning(event)?.outcome).toBe("info");
    }
    expect(tradeMeaning("")).toBeNull();
  });

  it("the sweep: ACTIVE is done, INACTIVE fails or undoes", () => {
    expect(sweepMeaning("ACTIVE", "partner_pending")?.outcome).toBe("done");
    expect(sweepMeaning("INACTIVE", "partner_pending")?.outcome).toBe("failed");
    expect(sweepMeaning("INACTIVE", "succeeded")?.outcome).toBe("undone");
    expect(sweepMeaning("PENDING_CHANGE", "partner_pending")?.outcome).toBe("info");
  });
});

describe("the sweep's tier", () => {
  it("is the only one, or the one marked default, always by name; none when there are none", () => {
    expect(tierFor([])).toBeNull();
    expect(tierFor([{ name: "gold", isDefault: false }])).toBe("gold");
    expect(
      tierFor([
        { name: "gold", isDefault: false },
        { name: "silver", isDefault: true },
      ]),
    ).toBe("silver");
  });

  it("is the founders' call when there are several and no single default", () => {
    for (const tiers of [
      [
        { name: "gold", isDefault: false },
        { name: "silver", isDefault: false },
      ],
      [
        { name: "gold", isDefault: true },
        { name: "silver", isDefault: true },
      ],
    ]) {
      expect(() => tierFor(tiers)).toThrow(BadRequest);
    }
  });

  it("names Alpaca's program as Alpaca does, and nothing more", () => {
    expect(SWEEP_NAME).toBe("Alpaca's FDIC Bank Sweep");
  });
});
