import { describe, expect, it } from "vitest";
import { nextWake } from "./admin-view";
import type { CaseEvent, Unstamped } from "./events";
import { CASE_EVENT_TYPES } from "./transition";
import { momentWithZone } from "./when";
import { eventWords } from "./words";

const now = new Date("2026-12-04T12:00:00Z");
const later = new Date("2026-12-07T12:00:00Z");
const open = {
  status: "in_progress" as const,
  agent: "waiting_reply" as const,
  nextAt: later,
  confirmAfter: null,
  revision: 0,
  jobs: [],
};

describe("what the team reads of a case", () => {
  it("has plain words for every event, never its code", () => {
    // Every field any event's words read.
    const all = {
      at: now,
      send: "follow_up",
      why: "no_reply",
      outcome: "done",
      result: "offer",
      to: "done",
      cents: 6420,
      seenOn: "2026-12-04",
      confirmAfter: "2027-01-02",
      chargedOn: "2026-12-04",
      sentSoFar: 1,
      by: "owner",
      accepted: true,
      closed: true,
      kind: "refusal",
      next: "ask_owner",
      round: 1,
      billOn: "2027-01-18",
      oldCents: 9799,
      newCents: 8799,
      agreedCents: 8799,
    };
    for (const type of CASE_EVENT_TYPES) {
      const event = {
        ...all,
        type,
        to: type === "team_changed" ? "done" : "held",
        why: type === "reply_kept" ? "unverified" : "no_reply",
      };
      const words = eventWords(event as unknown as CaseEvent);
      expect(words, type).toMatch(/^[A-Z]/);
      expect(words, type).not.toContain(type.includes("_") ? type : "_");
      expect(words, type).not.toContain("undefined");
    }
  });

  it("says a reply's meaning, and a hand-off's reason", () => {
    const said = (event: Unstamped) => eventWords({ ...event, at: now } as CaseEvent);
    expect(said({ type: "reply_read", outcome: "needs_info", next: "answer" })).toBe(
      "Read: they asked for a detail Jane can answer",
    );
    expect(said({ type: "send_started", send: "request", via: "resend" })).toBe(
      "About to send the request",
    );
    expect(said({ type: "handed_off", why: "send_unknown" })).toBe(
      "Passed to the team: an email may have gone out and the mail provider can't say",
    );
    expect(said({ type: "handed_off", why: "send_failed" })).toBe(
      "Passed to the team: the email didn't send after every try",
    );
  });

  it("says what happens next, and marks a case nothing will wake", () => {
    expect(
      nextWake(
        {
          ...open,
          jobs: [{ kind: "agent_step", wakeAt: later.toISOString(), revision: 0, runAt: later }],
        },
        now,
      ),
    ).toEqual({ words: "Follow-up timer", at: later, missing: false });
    expect(nextWake(open, now)).toEqual({
      words: "The daily follow-up run, from",
      at: later,
      missing: false,
    });
    expect(nextWake({ ...open, nextAt: null }, now)).toEqual({
      words: "No wake-up set",
      at: null,
      missing: true,
    });
    expect(nextWake({ ...open, status: "waiting_on_user", nextAt: null }, now)).toMatchObject({
      words: "Waiting on the person",
      missing: false,
    });
    expect(nextWake({ ...open, agent: "switching", nextAt: null }, now).missing).toBe(false);
  });

  it("gives a moment in the viewer's own zone, and says which", () => {
    expect(momentWithZone(now, "America/Los_Angeles")).toBe("Dec 4, 4:00 AM PST");
    expect(momentWithZone(now, "UTC")).toBe("Dec 4, 12:00 PM UTC");
  });
});
