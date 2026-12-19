import { describe, expect, it } from "vitest";
import { ALPACA_REWIND_MINUTES } from "@/config/connectors";
import { isEventId, rewound, tradeMeaning, ulidAt, ulidTime } from "./events";

// Where a later read of Alpaca's streams starts (spec step 302; SSE Events, Message Ordering): a
// few minutes before the last event read, by the time in that event's own id, with the id's random
// part zeroed, so never after it. Then what an order's end means when part of it filled, and when
// Alpaca takes a fill back.

const MINUTE = 60 * 1000;
// The account stream's documented example (AccountStatusEvent): its id and its time.
const EXAMPLE = "01F84ZC0H0Q1QN7XPNWX44HF5J";
const EXAMPLE_AT = "2021-06-14T09:59:15.232Z";

describe("where a later read starts", () => {
  it("reads an event id's time as Alpaca's example gives it, and makes the lowest id of a time", () => {
    expect(new Date(ulidTime(EXAMPLE)).toISOString()).toBe(EXAMPLE_AT);
    expect(ulidAt(Date.parse(EXAMPLE_AT))).toBe(`${EXAMPLE.slice(0, 10)}${"0".repeat(16)}`);
    expect(ulidAt(0)).toBe("0".repeat(26));
    // The last time a ULID can hold (48 bits).
    expect(ulidAt(2 ** 48 - 1)).toBe(`7ZZZZZZZZZ${"0".repeat(16)}`);
  });

  it("starts ALPACA_REWIND_MINUTES before the last event read, with nothing after it", () => {
    expect(ALPACA_REWIND_MINUTES).toBeGreaterThan(0);
    for (const id of [EXAMPLE, "01G112NTT0XAXKDZK3AABK68TH", "01JF0000000000000000000042"]) {
      const from = rewound(id);
      expect(from).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}0{16}$/);
      expect(ulidTime(id) - ulidTime(from)).toBe(ALPACA_REWIND_MINUTES * MINUTE);
      expect(from < id).toBe(true);
    }
    expect(new Date(ulidTime(rewound(EXAMPLE))).toISOString()).toBe(
      new Date(Date.parse(EXAMPLE_AT) - ALPACA_REWIND_MINUTES * MINUTE).toISOString(),
    );
  });

  it("keeps a cursor only at an event id that is a ULID", () => {
    expect(isEventId(EXAMPLE)).toBe(true);
    expect(isEventId(rewound(EXAMPLE))).toBe(true);
    // Not Crockford's base 32 (lower case, a U), too long, too short, or nothing like a ULID.
    const notBase32 = [EXAMPLE.toLowerCase(), `${EXAMPLE.slice(0, 25)}U`];
    for (const id of [...notBase32, `${EXAMPLE}0`, EXAMPLE.slice(1), "1 OR 1", ""]) {
      expect(isEventId(id), id).toBe(false);
    }
    for (const id of [undefined, null, 42, {}]) expect(isEventId(id)).toBe(false);
  });
});

describe("an order that ends with part of it filled", () => {
  it("is done when canceled or expired with shares bought, and failed with none", () => {
    for (const event of ["canceled", "expired"]) {
      expect(tradeMeaning(event, 3)).toEqual({
        outcome: "done",
        note: "Alpaca's sandbox filled part of the buy.",
      });
      expect(tradeMeaning(event, 0.25)?.outcome).toBe("done");
      expect(tradeMeaning(event, 0)?.outcome).toBe("failed");
      // An order with no filled_qty: Number(undefined) is no shares.
      expect(tradeMeaning(event, Number(undefined))?.outcome).toBe("failed");
    }
    // Rejected never bought anything.
    expect(tradeMeaning("rejected", 3)?.outcome).toBe("failed");
  });

  it("a fill taken back (trade_bust) is news only: what stands is Alpaca's to say", () => {
    expect(tradeMeaning("trade_bust")).toEqual({
      outcome: "info",
      note: "Alpaca's sandbox took back a fill on the buy.",
    });
    expect(tradeMeaning("trade_bust", 3)?.outcome).toBe("info");
  });
});
