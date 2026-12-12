import { describe, expect, it } from "vitest";
import { AGENT_MAX_FOLLOW_UPS } from "@/config/agent";
import { ActionStatus, AgentState } from "@/generated/prisma/client";
import { assertPayload, NEW_CASE, type CaseEvent, type CaseState, type Unstamped } from "./events";
import { CASE_EVENT_TYPES, transition } from "./transition";

// Every event against every state a case can be in: what's listed happens, everything else is
// refused and changes nothing.

const STATUSES = Object.values(ActionStatus);
const AGENTS = [null, ...Object.values(AgentState)];
const EVERY: CaseState[] = STATUSES.flatMap((status) => AGENTS.map((agent) => ({ status, agent })));
const OPEN = ["queued", "in_progress", "waiting_on_user"];
const CLOSED = ["done", "failed"];
const ALL_AGENTS = ["none", ...Object.values(AgentState)];

const word = (s: CaseState) => `${s.status}/${s.agent ?? "none"}`;
const at = new Date("2026-12-04T12:00:00Z");
const stamped = (event: Unstamped) => ({ ...event, at }) as CaseEvent;

// "statuses agents > status/agent": from each of those states, to that one. "=" keeps the part.
function moves(...rules: string[]): string[] {
  return rules.flatMap((rule) => {
    const [from, to] = rule.split(" > ");
    const [statuses, agents] = from!.split(" ");
    const [toStatus, toAgent] = to!.split("/");
    return statuses!.split("|").flatMap((status) =>
      agents!.split("|").map((agent) => {
        const next = `${toStatus === "=" ? status : toStatus}/${toAgent === "=" ? agent : toAgent}`;
        return `${status}/${agent} -> ${next}`;
      }),
    );
  });
}

const open = OPEN.join("|");
const closed = CLOSED.join("|");
const any = ALL_AGENTS.join("|");
const taken = ALL_AGENTS.filter((a) => a !== "none").join("|");

const TABLE: { event: Unstamped; allows: string[] }[] = [
  { event: { type: "started" }, allows: moves(`${open} none > =/working`) },
  { event: { type: "start_failed" }, allows: moves(`${open} working > =/none`) },
  { event: { type: "request_due" }, allows: moves(`${open} working > =/=`) },
  {
    event: { type: "request_sent", messageId: "m" },
    allows: moves(`${open} working > in_progress/waiting_reply`),
  },
  {
    event: { type: "follow_up_due", sentSoFar: 0 },
    allows: moves("in_progress waiting_reply > =/="),
  },
  {
    event: { type: "follow_up_due", sentSoFar: AGENT_MAX_FOLLOW_UPS },
    allows: moves("in_progress waiting_reply > queued/handed_off"),
  },
  {
    event: { type: "follow_up_sent", messageId: "m" },
    allows: moves(`${open}|${closed} ${taken} > =/=`),
  },
  {
    event: { type: "late_send", messageId: "m" },
    allows: moves(`${open}|${closed} ${taken} > =/=`),
  },
  {
    event: { type: "send_failed", send: "request" },
    allows: moves(`${open}|${closed} ${taken} > =/=`),
  },
  {
    event: { type: "send_started", send: "request", via: "resend" },
    allows: moves(`${open} working|waiting_reply > =/=`),
  },
  // A practice negotiation (src/lib/practice/): a vendor's reply weighed, the owner's answer, the
  // acceptance that left, and the next bill set against what was agreed.
  {
    event: { type: "offer_read", kind: "offer", next: "accept", round: 1 },
    allows: moves(`${open} working > =/=`),
  },
  {
    event: { type: "offer_read", kind: "offer", next: "push_back", round: 1 },
    allows: moves(`${open} working > =/=`),
  },
  {
    event: { type: "offer_read", kind: "refusal", next: "call", round: 1 },
    allows: moves(`${open} working > =/=`),
  },
  {
    event: { type: "offer_read", kind: "offer", next: "ask_owner", round: 1 },
    allows: moves(`${open} working > waiting_on_user/confirming`),
  },
  {
    event: { type: "offer_read", kind: "unclear", next: "hand_off", round: 1 },
    allows: moves(`${open} working > waiting_on_user/handed_off`),
  },
  {
    event: { type: "offer_decided", accepted: true },
    allows: moves("waiting_on_user confirming > in_progress/working"),
  },
  {
    event: { type: "offer_decided", accepted: false },
    allows: moves("waiting_on_user confirming > failed/finished"),
  },
  {
    event: { type: "acceptance_sent", messageId: "m1", billOn: "2027-01-18" },
    allows: moves(`${open} working > in_progress/switching`),
  },
  {
    event: {
      type: "bill_checked",
      result: "proven",
      oldCents: 9799,
      newCents: 8799,
      agreedCents: 8799,
    },
    allows: moves("in_progress switching > done/finished"),
  },
  {
    event: {
      type: "bill_checked",
      result: "not_applied",
      oldCents: 9799,
      newCents: 9799,
      agreedCents: 8799,
    },
    allows: moves("in_progress switching > waiting_on_user/handed_off"),
  },
  {
    event: { type: "handed_off", why: "no_reply" },
    allows: moves(`${open} working|waiting_reply|confirming|switching > queued/handed_off`),
  },
  {
    event: { type: "self_cancel_asked", confirmAfter: "2027-01-02" },
    allows: moves(`${open} working > waiting_on_user/confirming`),
  },
  {
    event: { type: "self_cancel_reported" },
    allows: moves("waiting_on_user confirming > in_progress/="),
  },
  {
    event: { type: "cancel_confirmed", by: "missed_charge" },
    allows: moves(`${open} confirming > done/finished`),
  },
  {
    event: { type: "cancel_charged", chargedOn: "2027-01-02" },
    allows: moves(`${open} confirming > waiting_on_user/handed_off`),
  },
  {
    event: { type: "cancel_reminded", chargedOn: "2027-01-02", confirmAfter: "2027-02-02" },
    allows: moves(`${open} confirming > waiting_on_user/=`),
  },
  {
    event: { type: "switch_asked" },
    allows: moves(`${open} working > waiting_on_user/switching`),
  },
  { event: { type: "switch_bound" }, allows: moves(`${open} working > in_progress/switching`) },
  { event: { type: "switch_confirmed" }, allows: moves(`${open} switching > done/finished`) },
  {
    event: { type: "reply_kept", messageId: "m", why: "unverified" },
    allows: moves(`${open}|${closed} ${any} > =/=`),
  },
  { event: { type: "reply_taken" }, allows: moves(`${open} waiting_reply > =/working`) },
  {
    event: { type: "reply_read", outcome: "done" },
    allows: moves(`${open} working > done/finished`),
  },
  {
    event: { type: "reply_read", outcome: "needs_info", next: "answer" },
    allows: moves(`${open} working > =/=`),
  },
  {
    event: { type: "reply_read", outcome: "needs_info", next: "ask" },
    allows: moves(`${open} working > waiting_on_user/waiting_reply`),
  },
  {
    event: { type: "reply_read", outcome: "needs_info", next: "never_share" },
    allows: moves(`${open} working > waiting_on_user/handed_off`),
  },
  {
    event: { type: "reply_read", outcome: "needs_person" },
    allows: moves(`${open} working > waiting_on_user/handed_off`),
  },
  {
    event: { type: "reply_read", outcome: "refused" },
    allows: moves(`${open} working > queued/handed_off`),
  },
  {
    event: { type: "reply_read", outcome: "unclear" },
    allows: moves(`${open} working > queued/handed_off`),
  },
  { event: { type: "reply_released" }, allows: moves(`${open} working > =/waiting_reply`) },
  {
    event: { type: "answer_given" },
    allows: moves("waiting_on_user working|waiting_reply > in_progress/="),
  },
  {
    event: { type: "answer_released" },
    allows: moves("in_progress working|waiting_reply > waiting_on_user/="),
  },
  {
    event: { type: "answer_sent", messageId: "m", by: "owner" },
    allows: moves(`${open} working|waiting_reply > in_progress/waiting_reply`),
  },
  {
    event: { type: "call_read", result: "lowered" },
    allows: moves(`${open} working > done/finished`),
  },
  {
    event: { type: "call_read", result: "offer" },
    allows: moves(`${open} working > waiting_on_user/confirming`),
  },
  {
    event: { type: "call_read", result: "needs_person" },
    allows: moves(`${open} working > waiting_on_user/handed_off`),
  },
  ...(["refused", "no_answer", "price_check", "unclear"] as const).map((result) => ({
    event: { type: "call_read", result } as const,
    allows: moves(`${open} working > queued/handed_off`),
  })),
  {
    event: { type: "offer_answered", accepted: true },
    allows: moves("waiting_on_user confirming > queued/handed_off"),
  },
  {
    event: { type: "offer_answered", accepted: false },
    allows: moves("waiting_on_user confirming > failed/finished"),
  },
  { event: { type: "resumed" }, allows: moves("queued handed_off > =/working") },
  {
    event: { type: "refund_seen", cents: 100, seenOn: "2027-01-02", closed: true },
    allows: moves(
      `${open} none > done/none`,
      `${open} ${taken} > done/finished`,
      `done ${any} > =/=`,
    ),
  },
  {
    event: { type: "saving_checked", to: "verified", cents: 100 },
    allows: moves(`done ${any} > =/=`),
  },
  {
    event: { type: "team_changed", to: "waiting_on_user" },
    allows: moves(
      "waiting_on_user " + any + " > =/=",
      "queued|in_progress none > waiting_on_user/none",
      `queued|in_progress ${taken} > waiting_on_user/handed_off`,
    ),
  },
  {
    event: { type: "finished" },
    allows: moves(`${open} none|working > done/finished`),
  },
];

describe("what happens to a case", () => {
  it("has a rule for every event", () => {
    expect([...new Set(TABLE.map((t) => t.event.type))].sort()).toEqual(
      [...CASE_EVENT_TYPES].sort(),
    );
  });

  describe.each(TABLE.map((t) => ({ ...t, name: JSON.stringify(t.event) })))(
    "$name",
    ({ event, allows }) => {
      it("happens only where listed, and is refused everywhere else without changing a thing", () => {
        const happened: string[] = [];
        for (const state of EVERY) {
          const result = transition(state, stamped(event));
          if (result.refused === null) {
            happened.push(`${word(state)} -> ${word(result.state)}`);
          } else {
            expect(result.state, word(state)).toEqual(state);
            expect(result.effects, word(state)).toEqual([]);
          }
        }
        expect(happened.sort()).toEqual([...allows].sort());
      });
    },
  );

  const waiting: CaseState = { status: "in_progress", agent: "waiting_reply" };
  const effects = (state: CaseState, event: Unstamped) =>
    transition(state, stamped(event)).effects.map((e) =>
      e.kind === "send" ? `send ${e.message}` : e.kind,
    );

  it("refuses a reply once the case is finished, and a timer for a state the case has left", () => {
    const finished: CaseState = { status: "done", agent: "finished" };
    expect(transition(finished, stamped({ type: "reply_taken" })).refused).toBe("closed");
    expect(transition(finished, stamped({ type: "follow_up_due", sentSoFar: 0 })).refused).toBe(
      "closed",
    );
    const handed: CaseState = { status: "queued", agent: "handed_off" };
    expect(transition(handed, stamped({ type: "follow_up_due", sentSoFar: 0 })).refused).toBe(
      "agent",
    );
    // The company's question is with the person: nothing follows up meanwhile.
    expect(
      transition(
        { status: "waiting_on_user", agent: "waiting_reply" },
        stamped({ type: "follow_up_due", sentSoFar: 0 }),
      ).refused,
    ).toBe("status");
  });

  it("says what should be done about it", () => {
    const working: CaseState = { status: "queued", agent: "working" };
    expect(effects(NEW_CASE, { type: "started" })).toEqual([]);
    expect(effects(working, { type: "request_due" })).toEqual(["send request"]);
    expect(effects(working, { type: "request_sent", messageId: "m" })).toEqual([
      "wake",
      "tell_person",
    ]);
    expect(effects(waiting, { type: "follow_up_due", sentSoFar: 1 })).toEqual([
      "send follow_up",
      "wake",
    ]);
    // The follow-ups are spent: passed on, nothing sent.
    expect(effects(waiting, { type: "follow_up_due", sentSoFar: AGENT_MAX_FOLLOW_UPS })).toEqual(
      [],
    );
    expect(
      effects(
        { status: "in_progress", agent: "working" },
        { type: "reply_read", outcome: "needs_info", next: "answer" },
      ),
    ).toEqual(["send answer"]);
    expect(
      effects({ status: "waiting_on_user", agent: "waiting_reply" }, { type: "answer_given" }),
    ).toEqual(["send answer"]);
    expect(
      effects({ status: "in_progress", agent: "working" }, { type: "reply_read", outcome: "done" }),
    ).toEqual(["tell_person"]);
  });
});

describe("a log's payload", () => {
  it("takes ids, codes, figures and days", () => {
    expect(() =>
      assertPayload({
        messageId: "cmxa1210h000itkd0q0vbffc9",
        why: "no_reply",
        cents: 6_420,
        closed: true,
        fromAgent: null,
        seenOn: "2027-01-02",
        holdUntil: "2027-01-02T10:00:00.000Z",
      }),
    ).not.toThrow();
  });

  it.each([
    ["words", "Please cancel my account"],
    ["an address", "alex@example.com"],
    ["a card number", "4111111111111111"],
    ["a phone number", "555-123-4567"],
    ["a long string", "a".repeat(65)],
    ["a fraction", 1.5],
    ["a list", ["a"]],
    ["an object", { body: "x" }],
  ])("refuses %s, without repeating it", (_, value) => {
    expect(() => assertPayload({ note: value })).toThrow(
      "A case event's payload holds ids, codes and figures only (note)",
    );
  });
});
