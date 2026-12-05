import { describe, expect, it } from "vitest";
import { wakeUps, type WakingJob, type Waiting } from "./invariants";

const now = new Date("2026-12-04T12:00:00Z");
const later = new Date("2026-12-07T12:00:00Z");
const earlier = new Date("2026-12-01T12:00:00Z");
const timer = (at: Date, revision = 0): WakingJob => ({
  kind: "agent_step",
  wakeAt: at.toISOString(),
  revision,
});
const job = (kind: string): WakingJob => ({ kind, wakeAt: null, revision: null });
const of = (agent: string, over: Partial<Waiting> = {}) =>
  wakeUps(
    { id: "a", agent, nextAt: null, confirmAfter: null, revision: 0, jobs: [], ...over },
    now,
  );

describe("how many things will wake a case", () => {
  it.each([
    ["being worked, with its first step queued", of("working", { jobs: [job("agent_step")] }), 1],
    ["being worked, with a send under way", of("working", { jobs: [job("agent_send")] }), 1],
    ["being worked, with a reply being read", of("working", { jobs: [job("agent_reply")] }), 1],
    ["being worked, with only a moment on it", of("working", { nextAt: later }), 0],
    ["being worked, with nothing", of("working"), 0],
    ["waiting, with its timer", of("waiting_reply", { nextAt: later, jobs: [timer(later)] }), 1],
    ["waiting, with only its moment still to come", of("waiting_reply", { nextAt: later }), 1],
    ["waiting, with its moment gone and no job", of("waiting_reply", { nextAt: earlier }), 0],
    [
      "waiting, with a timer for a moment it left",
      of("waiting_reply", { jobs: [timer(later)] }),
      0,
    ],
    [
      "waiting, with a timer from before the team touched it",
      of("waiting_reply", { nextAt: earlier, revision: 1, jobs: [timer(earlier, 0)] }),
      0,
    ],
    [
      "waiting, with a first step left over",
      of("waiting_reply", { nextAt: earlier, jobs: [job("agent_step")] }),
      0,
    ],
    [
      "waiting, with a follow-up under way and the next timer set",
      of("waiting_reply", { nextAt: later, jobs: [job("agent_send"), timer(later)] }),
      1,
    ],
    [
      "waiting on a call's result",
      of("waiting_reply", { jobs: [job("voice_simulated_result")] }),
      1,
    ],
    [
      "worked, with two first steps",
      of("working", { jobs: [job("agent_step"), job("agent_step")] }),
      2,
    ],
    ["watching a cancellation to a date", of("confirming", { confirmAfter: later }), 1],
    ["watching a cancellation with no date", of("confirming"), 0],
  ])("%s", (_, got, expected) => {
    expect(got).toBe(expected);
  });
});
