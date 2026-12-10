import { describe, expect, it } from "vitest";
import * as choices from "./choices";
import type { Decision } from "./decisions";
import { decisionFaults, type RecordedDecision } from "./invariants";
import type { LoggedEvent } from "./replay";

// The four things that must hold of a case's decision records.

const event = (seq: number, type: string, payload: Record<string, unknown> = {}): LoggedEvent => ({
  seq,
  type,
  channel: null,
  payload,
  createdAt: new Date(Date.UTC(2027, 0, seq)),
});
const record = (seq: number, eventSeq: number | null, d: Decision): RecordedDecision => ({
  seq,
  eventSeq,
  point: d.point,
  options: d.options,
  chosen: d.chosen,
  why: d.why,
  facts: d.facts,
});

const log = [
  event(1, "started"),
  event(2, "request_due"),
  event(3, "request_sent", { messageId: "m1" }),
  event(4, "follow_up_due", { sentSoFar: 0 }),
  event(5, "follow_up_sent", { messageId: "m2" }),
];
const records = [
  record(1, 1, choices.takeOn("card", 0)),
  record(2, 2, choices.goAhead("email")),
  record(3, 3, choices.messagePassed()),
  record(4, 4, choices.timer(0, 2, "follow_up")),
];
const fine = { unrecorded: false, choseRuledOut: false, numberGaps: false, trimmed: false };

describe("a case's decision records", () => {
  it("hold when each choice has its record and a plain fact has none", () => {
    expect(decisionFaults(log, records)).toEqual(fine);
  });

  it("allow a record no event came of", () => {
    const skipped = record(5, null, choices.noLongerWanted("follow_up"));
    expect(decisionFaults(log, [...records, skipped])).toEqual(fine);
  });

  it("don't ask a case older than its records for the ones from before", () => {
    const later = records.slice(2).map((r, i) => ({ ...r, seq: i + 1 }));
    expect(decisionFaults(log, later)).toEqual(fine);
  });

  it.each([
    ["a choice with no record", records.filter((r) => r.eventSeq !== 3)],
    ["a choice with two", [...records, { ...records[3]!, seq: 5 }]],
    [
      "a record that says something else was chosen",
      [...records.slice(0, 3), record(4, 4, choices.timer(2, 2, "team"))],
    ],
    [
      "a record of the wrong decision",
      [...records.slice(0, 3), { ...records[2]!, seq: 4, eventSeq: 4 }],
    ],
    ["a record on a plain fact", [...records, record(5, 5, choices.messagePassed())]],
    ["a record on an event that isn't there", [...records, record(5, 9, choices.messagePassed())]],
  ])("show %s", (_, found) => {
    expect(decisionFaults(log, found)).toMatchObject({ unrecorded: true });
  });

  it("holds a hand-off's record to the hand-off's own reason", () => {
    const handed = [event(1, "handed_off", { why: "no_support_email" })];
    const of = (why: "no_support_email" | "email_off") => [
      record(1, 1, choices.toTeam("email", why)),
    ];
    expect(decisionFaults(handed, of("no_support_email"))).toEqual(fine);
    expect(decisionFaults(handed, of("email_off")).unrecorded).toBe(true);
  });

  it("show a choice that was ruled out", () => {
    const ruledOut = { ...records[3]!, chosen: "team" };
    expect(decisionFaults(log, [...records.slice(0, 3), ruledOut]).choseRuledOut).toBe(true);
  });

  it("show a record that had to be trimmed", () => {
    const trimmed = { ...records[3]!, why: ["follow_ups_left", "record_trimmed"] };
    expect(decisionFaults(log, [...records.slice(0, 3), trimmed])).toEqual({
      ...fine,
      trimmed: true,
    });
  });

  it("show a number skipped", () => {
    const gap = [...records.slice(0, 3), { ...records[3]!, seq: 6 }];
    expect(decisionFaults(log, gap)).toEqual({ ...fine, numberGaps: true });
  });
});
