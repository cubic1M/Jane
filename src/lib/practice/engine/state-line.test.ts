import { describe, expect, it } from "vitest";
import { stateLine } from "./report";

describe("the case in one plain line", () => {
  it("says a stopped case is stopped, not that Jane is working on it", () => {
    expect(stateLine("queued", "handed_off")).toBe(
      "Stopped: one of Jane's messages didn't pass its own checks",
    );
    expect(stateLine("queued", "working")).toBe("Jane is working on it");
  });

  it("says where each of the others stands", () => {
    expect(stateLine("waiting_on_user", "confirming")).toBe("Waiting for your yes or no");
    expect(stateLine("waiting_on_user", "handed_off")).toBe("Back with you");
    expect(stateLine("waiting_on_user", "waiting_reply")).toBe("Back with you");
    expect(stateLine("in_progress", "switching")).toBe("Waiting for next month's bill");
    expect(stateLine("done", "finished")).toMatch(/^Finished/);
    expect(stateLine("failed", "finished")).toMatch(/^Closed/);
  });
});

describe("a day in words", () => {
  it("is the whole month, never the code", async () => {
    const { longDate } = await import("./words");
    expect(longDate("2027-01-13")).toBe("January 13, 2027");
    expect(longDate("2026-12-31")).toBe("December 31, 2026");
    expect(longDate("2028-02-29")).toBe("February 29, 2028");
  });
});
