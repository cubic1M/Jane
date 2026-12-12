import { describe, expect, it } from "vitest";
import { AGENT_MAX_FOLLOW_UPS } from "@/config/agent";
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
// Records were kept from the very first event of this case.
const WHOLE = new Date(0);
const fine = { unrecorded: false, choseRuledOut: false, numberGaps: false, trimmed: false };

describe("a case's decision records", () => {
  it("hold when each choice has its record and a plain fact has none", () => {
    expect(decisionFaults(log, records, WHOLE)).toEqual(fine);
  });

  it("allow a record no event came of", () => {
    const skipped = record(5, null, choices.noLongerWanted("follow_up"));
    expect(decisionFaults(log, [...records, skipped], WHOLE)).toEqual(fine);
  });

  it("don't ask a case older than its records for the ones from before", () => {
    const later = records.slice(2).map((r, i) => ({ ...r, seq: i + 1 }));
    // Records began being kept with the third event.
    expect(decisionFaults(log, later, log[2]!.createdAt)).toEqual(fine);
  });

  it("ask for nothing when no record has ever been written", () => {
    expect(decisionFaults(log, [], null)).toEqual(fine);
  });

  it("show a case none of whose records were kept, once records were being kept", () => {
    expect(decisionFaults(log, [], WHOLE)).toEqual({ ...fine, unrecorded: true });
  });

  it("show a first choice whose record was dropped, though later ones were kept", () => {
    const kept = records.slice(1).map((r, i) => ({ ...r, seq: i + 1 }));
    expect(decisionFaults(log, kept, WHOLE)).toEqual({ ...fine, unrecorded: true });
    // The way the check used to read it: from the first record there is, so it passed.
    expect(decisionFaults(log, kept, log[1]!.createdAt)).toEqual(fine);
  });

  it("holds a follow-up's record to the limit the event implies, not the record's own", () => {
    // Says three were allowed and chose to follow up: right by its own limit, wrong by the table's.
    const own = record(4, 4, choices.timer(0, AGENT_MAX_FOLLOW_UPS + 1, "follow_up"));
    expect(decisionFaults(log, [...records.slice(0, 3), own], WHOLE).unrecorded).toBe(true);
    const spent = [event(1, "follow_up_due", { sentSoFar: AGENT_MAX_FOLLOW_UPS })];
    const ofLimit = (limit: number) => [
      record(1, 1, choices.timer(AGENT_MAX_FOLLOW_UPS, limit, "team")),
    ];
    expect(decisionFaults(spent, ofLimit(AGENT_MAX_FOLLOW_UPS), WHOLE)).toEqual(fine);
    expect(decisionFaults(spent, ofLimit(AGENT_MAX_FOLLOW_UPS - 1), WHOLE).unrecorded).toBe(true);
    // And of how many had been sent.
    const wrongCount = [record(1, 1, choices.timer(0, AGENT_MAX_FOLLOW_UPS, "team"))];
    expect(decisionFaults(spent, wrongCount, WHOLE).unrecorded).toBe(true);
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
    expect(decisionFaults(log, found, WHOLE)).toMatchObject({ unrecorded: true });
  });

  it("holds a hand-off's record to the hand-off's own reason", () => {
    const handed = [event(1, "handed_off", { why: "no_support_email" })];
    const of = (why: "no_support_email" | "email_off") => [
      record(1, 1, choices.toTeam("email", why)),
    ];
    expect(decisionFaults(handed, of("no_support_email"), WHOLE)).toEqual(fine);
    expect(decisionFaults(handed, of("email_off"), WHOLE).unrecorded).toBe(true);
  });

  it("show a choice that was ruled out", () => {
    const ruledOut = { ...records[3]!, chosen: "team" };
    expect(decisionFaults(log, [...records.slice(0, 3), ruledOut], WHOLE).choseRuledOut).toBe(true);
  });

  it("show a record that had to be trimmed", () => {
    const trimmed = { ...records[3]!, why: ["follow_ups_left", "record_trimmed"] };
    expect(decisionFaults(log, [...records.slice(0, 3), trimmed], WHOLE)).toEqual({
      ...fine,
      trimmed: true,
    });
  });

  it("show a number skipped", () => {
    const gap = [...records.slice(0, 3), { ...records[3]!, seq: 6 }];
    expect(decisionFaults(log, gap, WHOLE)).toEqual({ ...fine, numberGaps: true });
  });
});
