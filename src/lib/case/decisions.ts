import { assertPayload, type CaseEventType } from "./events";

// What was chosen on a case, as the record keeps it (case_decisions). Pure: the shape of a
// decision, what it may hold, and which events are choices. What each choice looks like is in
// ./choices.ts, and ./log.ts writes it.
//
// A record holds codes, ids, whole-number figures and days, like the log: never a sentence, a
// prompt, an AI's answer, or words a company or the person wrote. The words an admin reads come
// from ./decision-words.ts when the page is drawn.

// "choice": something was weighed, so the event comes with a decision. "fact": it only reports
// what happened. A new event doesn't compile until it is one of the two.
export const EVENT_KIND = {
  // Take it on now, or hold it back so the yes can be taken back.
  started: "choice",
  // No longer written.
  start_failed: "fact",
  // Which way the case goes: written to the company.
  request_due: "choice",
  // The message passed its checks and went (or the call was placed).
  request_sent: "choice",
  // Follow up, or pass it on.
  follow_up_due: "choice",
  // The follow-up decided on above has left.
  follow_up_sent: "fact",
  // An email left after the case had moved on.
  late_send: "fact",
  // The mail provider didn't take it. Giving up after the last try is its own hand-off.
  send_failed: "fact",
  // The send mark: this email goes.
  send_started: "choice",
  handed_off: "choice",
  self_cancel_asked: "choice",
  // The person says they cancelled.
  self_cancel_reported: "fact",
  cancel_confirmed: "choice",
  cancel_charged: "choice",
  cancel_reminded: "choice",
  switch_asked: "choice",
  switch_bound: "choice",
  switch_confirmed: "choice",
  reply_kept: "choice",
  reply_taken: "choice",
  reply_read: "choice",
  // The reading broke, so the reply is waiting again.
  reply_released: "fact",
  answer_given: "choice",
  // The person's answer didn't send.
  answer_released: "fact",
  // The answer decided on earlier has left.
  answer_sent: "fact",
  call_read: "choice",
  offer_answered: "choice",
  // A practice vendor's reply weighed: accept, ask the owner, push back, call or hand over.
  offer_read: "choice",
  // The owner's yes or no to an offer that was theirs to take.
  offer_decided: "choice",
  // The acceptance decided on earlier has left.
  acceptance_sent: "fact",
  // Next month's bill set against what was agreed.
  bill_checked: "choice",
  // The team added the missing support email, and every case waiting on it goes back.
  resumed: "fact",
  refund_seen: "choice",
  saving_checked: "choice",
  team_changed: "choice",
  // A sample person's past win, already done when it is made.
  finished: "fact",
} as const satisfies Record<CaseEventType, "choice" | "fact">;

export type ChoiceEventType = {
  [T in CaseEventType]: (typeof EVENT_KIND)[T] extends "choice" ? T : never;
}[CaseEventType];

export const isChoiceEvent = (type: string): type is ChoiceEventType =>
  (EVENT_KIND as Record<string, string>)[type] === "choice";

export type Decider = "code" | "ai" | "owner" | "team";

// One thing that could have been done. Not open: the rule in blockedBy ruled it out.
export type Option = { code: string; open: boolean; blockedBy: string | null };

export type Fact = string | number | boolean | null | string[];

// What an AI step did, where one took part. `used` false: its answer wasn't, and a rule in code
// decided instead.
export type AiPart = {
  model: string;
  ms: number;
  inputTokens: number | null;
  outputTokens: number | null;
  passed: string[];
  failed: string[];
  used: boolean;
};

// A model's id as the record may hold it: ids from some providers carry characters a code can't.
export function modelCode(model: string): string {
  const code = model.replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 64);
  return /^[\d.:-]*$/.test(code) ? "unknown" : code;
}

export type Decision = {
  // Which decision this is.
  point: string;
  options: Option[];
  chosen: string;
  why: string[];
  by: Decider;
  // The situation it was chosen in.
  facts: Record<string, Fact>;
  ai: AiPart | null;
};

// Every leaf of a decision held to the rule a log's payload is held to (assertPayload).
function assertLeaves(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertLeaves(item, `${path}.${i}`));
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      // A name is held to the rule too, and isn't repeated if it fails.
      assertPayload({ [`${path}.?`]: key });
      assertLeaves(item, `${path}.${key}`);
    }
  } else {
    assertPayload({ [path]: value });
  }
}

export function assertDecision(decision: Decision): void {
  assertLeaves(decision, "decision");
  const open = decision.options.filter((o) => o.open).map((o) => o.code);
  if (!open.includes(decision.chosen)) {
    throw new Error(`A decision's choice is one of its open options (${decision.point})`);
  }
}

// Added to a record's reasons when part of it couldn't be kept.
export const TRIMMED = "record_trimmed";

function passes(value: unknown): boolean {
  try {
    assertLeaves(value, "leaf");
    return true;
  } catch {
    return false;
  }
}

export type Keepable = {
  // The record to write; null when not even the choice can be kept.
  kept: Decision | null;
  // What was left out, by key only, never by value.
  failed: string[];
};

function trim(decision: Decision): Keepable {
  const failed: string[] = [];
  const keep = (key: string, value: unknown) => {
    const ok = passes(value);
    if (!ok) failed.push(key);
    return ok;
  };
  const options = decision.options.filter((option, i) => keep(`options.${i}`, option));
  const why = decision.why.filter((code, i) => keep(`why.${i}`, code));
  const facts = Object.fromEntries(
    Object.entries(decision.facts).filter(([key, value]) =>
      // A key that is no code is not repeated either.
      passes(key) ? keep(`facts.${key}`, value) : keep("facts.?", key),
    ),
  );
  const ai = decision.ai && keep("ai", decision.ai) ? decision.ai : null;
  const { point, chosen, by } = decision;
  const essentials = [keep("point", point), keep("chosen", chosen), keep("by", by)];
  if (essentials.includes(false)) return { kept: null, failed };
  if (!options.some((o) => o.open && o.code === chosen)) {
    return { kept: null, failed: [...failed, "chosen"] };
  }
  return {
    kept: { point, options, chosen, why: [...why, TRIMMED], by, facts, ai },
    failed,
  };
}

// What of a decision can be kept. A record must never be what stops a case, so one that fails its
// own check isn't refused where it is written: what fails is left out and the record says it was
// trimmed. Never throws.
export function keepDecision(decision: Decision): Keepable {
  try {
    assertDecision(decision);
    return { kept: decision, failed: [] };
  } catch {
    // Taken apart below.
  }
  try {
    return trim(decision);
  } catch {
    return { kept: null, failed: ["decision"] };
  }
}

// A decision as the columns that hold it.
export function decisionRow(decision: Decision) {
  assertDecision(decision);
  const { point, options, chosen, why, by, facts, ai } = decision;
  return { point, options, chosen, why, decidedBy: by, facts, ...(ai ? { ai } : {}) };
}
