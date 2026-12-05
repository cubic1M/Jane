import { describe, expect, it } from "vitest";
import type { CaseEvent, CaseState, Unstamped } from "./events";
import { stepChange, underWay } from "./step";
import { CASE_EVENT_TYPES, transition } from "./transition";

const at = new Date("2026-12-04T12:00:00Z");
const stamped = (event: Unstamped) => ({ ...event, at }) as CaseEvent;
const waiting: CaseState = { status: "in_progress", agent: "waiting_reply" };
const working: CaseState = { status: "in_progress", agent: "working" };
const after = (state: CaseState, event: Unstamped) =>
  stepChange(stamped(event), transition(state, stamped(event)).state);

describe("what an event does to the attempt it happens in", () => {
  it("begins the email thread when the first message is decided on, and waits once it left", () => {
    expect(after({ status: "queued", agent: "working" }, { type: "request_due" })).toEqual({
      begins: "email",
      status: "running",
    });
    expect(after(working, { type: "request_sent", messageId: "m", channel: "voice" })).toEqual({
      begins: "voice",
      status: "waiting",
    });
  });

  it("ends it as the follow-up timer decides", () => {
    expect(after(waiting, { type: "follow_up_due", sentSoFar: 0 })).toEqual({ status: "waiting" });
    expect(after(waiting, { type: "follow_up_due", sentSoFar: 9 })).toMatchObject({
      status: "failed",
      result: "no_reply",
    });
  });

  it.each([
    [{ type: "reply_read", outcome: "done" }, "done", "done"],
    [{ type: "reply_read", outcome: "refused" }, "failed", "refused"],
    [{ type: "reply_read", outcome: "needs_person" }, "failed", "needs_person"],
    [{ type: "reply_read", outcome: "needs_info", next: "never_share" }, "failed", "never_share"],
    [{ type: "handed_off", why: "switch_new_service" }, "done", "switch_new_service"],
    [{ type: "handed_off", why: "switch_not_seen" }, "failed", "switch_not_seen"],
  ] as const)("says how it came out: %o", (event, status, result) => {
    expect(after(working, event)).toMatchObject({ status, result });
  });

  it("skips it when the team takes the case", () => {
    expect(after(waiting, { type: "team_changed", to: "waiting_on_user" })).toMatchObject({
      status: "skipped",
      result: "team",
    });
  });

  it("begins the person's own step with the date it is watched to", () => {
    expect(
      after(
        { status: "queued", agent: "working" },
        {
          type: "self_cancel_asked",
          confirmAfter: "2027-01-02",
        },
      ),
    ).toEqual({ begins: "owner", status: "waiting", deadlineAt: new Date("2027-01-02") });
  });

  it("records the attempt of a case already under way from what can only happen during one", () => {
    expect(underWay(stamped({ type: "reply_taken", channel: "voice" }))).toBe("voice");
    expect(underWay(stamped({ type: "follow_up_due", sentSoFar: 0 }))).toBe("email");
    expect(underWay(stamped({ type: "cancel_confirmed", by: "missed_charge" }))).toBe("owner");
    for (const type of ["started", "reply_kept", "team_changed", "refund_seen"] as const) {
      expect(underWay(stamped({ type } as Unstamped))).toBeNull();
    }
  });

  it("answers for every event", () => {
    for (const type of CASE_EVENT_TYPES) {
      expect(() => stepChange(stamped({ type } as Unstamped), waiting)).not.toThrow(
        /Unhandled case event/,
      );
    }
  });
});
