import { describe, expect, it } from "vitest";
import { describeFunnel } from "./describe";

// The founders' timeline (/admin/activity) for a join to the Jane Cash waitlist (spec step 298):
// plain words, with nothing from the event's properties, so never an amount.
describe("a Jane Cash waitlist join on the timeline", () => {
  it.each(["card", "plan", "report"])("reads plainly when it came from the %s", (from) => {
    expect(
      describeFunnel({
        at: new Date(Date.UTC(2026, 11, 17, 15)),
        name: "jane_cash_waitlist_joined",
        properties: { from },
      }),
    ).toEqual({ text: "joined the Jane Cash waitlist", warn: false });
  });
});
