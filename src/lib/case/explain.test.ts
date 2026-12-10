import { describe, expect, it } from "vitest";
import { AGENT_MAX_FOLLOW_UPS } from "@/config/agent";
import { explainCase } from "./explain";
import { replay, type LoggedEvent } from "./replay";

// The step-through of a case, worked out from its log alone.

const rows = (...events: [type: string, payload?: Record<string, unknown>][]): LoggedEvent[] =>
  events.map(([type, payload], i) => ({
    seq: i + 1,
    type,
    channel: null,
    payload: payload ?? {},
    createdAt: new Date(Date.UTC(2027, 0, 1 + i)),
  }));

describe("a case, one step at a time", () => {
  it("says for each event how the case stood, what it set off and the rule's reason", () => {
    const steps = explainCase(
      rows(
        ["started"],
        ["request_due"],
        ["request_sent", { messageId: "m1" }],
        ["follow_up_due", { sentSoFar: 0 }],
        ["follow_up_due", { sentSoFar: AGENT_MAX_FOLLOW_UPS }],
      ),
    );
    expect(
      steps.map((s) => [
        s.type,
        `${s.before.status}/${s.before.agent} > ${s.after.status}/${s.after.agent}`,
        s.effects.map((e) => e.kind),
        s.reason,
      ]),
    ).toEqual([
      ["started", "queued/null > queued/working", [], "agent_takes_it"],
      ["request_due", "queued/working > queued/working", ["send"], "write_to_company"],
      [
        "request_sent",
        "queued/working > in_progress/waiting_reply",
        ["wake", "tell_person"],
        "wait_for_reply",
      ],
      [
        "follow_up_due",
        "in_progress/waiting_reply > in_progress/waiting_reply",
        ["send", "wake"],
        "follow_ups_left",
      ],
      ["follow_up_due", "in_progress/waiting_reply > queued/handed_off", [], "follow_ups_spent"],
    ]);
  });

  it("ends where the replay ends, and marks what couldn't have happened", () => {
    const log = rows(["started"], ["finished"], ["reply_taken"]);
    const steps = explainCase(log);
    expect(steps.at(-1)).toMatchObject({ refused: "closed", reason: "refused_closed" });
    expect(steps.at(-1)!.after).toEqual(replay(log).state);
  });

  it("starts from where an older case stood, and passes over an event it doesn't know", () => {
    const [known, unknown] = explainCase(
      rows(
        ["reply_taken", { fromStatus: "in_progress", fromAgent: "waiting_reply" }],
        ["offer_made"],
      ),
    );
    expect(known).toMatchObject({
      before: { status: "in_progress", agent: "waiting_reply" },
      after: { status: "in_progress", agent: "working" },
      reason: "reply_being_read",
    });
    expect(unknown).toMatchObject({ reason: null, effects: [], after: known!.after });
  });
});
