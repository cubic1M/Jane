import { describe, expect, it } from "vitest";
import { quantityOf, sameQuantity } from "./quantity";

// F3(c): a change in the number of lines or seats is not a price rise.

describe("quantityOf", () => {
  it.each([
    ["Voice seats 12 x $25.00 $300.00", 12],
    ["Voice seats 12 @ $25.00 $300.00", 12],
    ["Hosted voice  x12  $300.00", 12],
    ["12 seats  $300.00", 12],
    ["Mobile lines (3 lines) $90.00", 3],
    ["Qty 5 Desk phone rental $50.00", 5],
    ["Quantity: 7 SIP trunks $70.00", 7],
  ])("reads the count in %s", (text, n) => {
    expect(quantityOf(text)).toEqual({ kind: "count", n });
  });

  it.each([
    "Business Internet 500 Mbps $89.99",
    "Static IP block Nov 18 - Dec 17 $15.00",
    "Voice line access $45.00",
    "Static IP 5 usable addresses $20.00",
  ])("says nothing for a flat charge: %s", (text) => {
    expect(quantityOf(text)).toEqual({ kind: "none" });
  });

  it.each([
    "Voice seats Qty $300.00",
    "Voice seats 12.5 x $25.00 $312.50",
    "Voice seats 12 x $25.00 and 14 seats $300.00",
  ])("is unreadable when it shows a count it can not read cleanly: %s", (text) => {
    expect(quantityOf(text)).toEqual({ kind: "unreadable" });
  });
});

describe("sameQuantity", () => {
  it("is the same for two flat charges and for the same count", () => {
    expect(sameQuantity("Internet 500 $89.99", "Internet 500 $79.99")).toBe(true);
    expect(sameQuantity("Seats 12 x $25.00 $300.00", "Seats 12 x $20.00 $240.00")).toBe(true);
  });

  it("is not the same when the count differs, is on one line only, or can not be read", () => {
    expect(sameQuantity("Seats 14 x $25.00 $350.00", "Seats 12 x $25.00 $300.00")).toBe(false);
    expect(sameQuantity("Seats 12 x $25.00 $300.00", "Seats $300.00")).toBe(false);
    expect(sameQuantity("Seats Qty $300.00", "Seats Qty $300.00")).toBe(false);
  });
});
