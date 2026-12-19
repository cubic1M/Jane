import type { GateOneConfig } from "@/config/gate-one";
import { PLAID_TRIAL_ITEM_LIMIT } from "@/config/plaid-items";
import { addDays, isoDay } from "@/lib/dates";
import type {
  GateOneCounts,
  GateOneMet,
  GateOneNumber,
  GateOnePass,
  WaitlistFrom,
} from "./gate-one";
import { bankConnectionsLine } from "./plaid/item-count";

// The Gate 1 block's words (spec step 299), on the founders' admin page: plain operational words.
// The definitions are built from the config's numbers, so changing a target or a day there changes
// what the page says.

export const GATE_ONE_CONFIG_FILE = "src/config/gate-one.ts";

// Said first when #2 isn't met: the founders' words (2026-12-18), as they wrote them.
export const APPROVED_BELOW_TARGET =
  "Approved a move is below its target: fix the product before signing a partner (founders, 2026-12-18)";

export const GATE_ONE_UNSET = `Gate 1 shows no numbers until the founders set its start day and its gate day in ${GATE_ONE_CONFIG_FILE}.`;

export const GATE_ONE_INVALID = `Gate 1 shows no numbers: the start day and the gate day in ${GATE_ONE_CONFIG_FILE} must be real days, written YYYY-MM-DD, with the start day before the gate day.`;

export function numberNames(config: GateOneConfig): Record<GateOneNumber, string> {
  return {
    linked: "#1 Linked users",
    approved: "#2 Approved a move",
    active: `#3 Active in days ${config.activeFromDay}–${config.activeToDay}`,
    waitlist: "#4 Jane Cash waitlist",
    members: "#5 Founding members",
    ownAi: "#6 Their own AI",
  };
}

export function targetWords(config: GateOneConfig): Record<GateOneNumber, string> {
  const share = config.shareTargets;
  return {
    linked: `${config.linkedTarget} or more`,
    approved: `${share.approved}% or more`,
    active: `${share.active}% or more`,
    waitlist: `${share.waitlist}% or more`,
    members: `${share.members}% or more`,
    ownAi: `${share.ownAi}% or more`,
  };
}

// n of N and the share, rounded down so a share shown at its target is always met.
const share = (part: number, whole: number, of = "") =>
  `${part} of ${whole}${of} (${whole === 0 ? "nobody to count yet" : `${Math.floor((part * 100) / whole)}%`})`;

const PLACES: Record<WaitlistFrom, string> = {
  card: "from the idle-cash card",
  plan: "from the plan item",
  report: "from the box on /report",
  unknown: "with no place recorded",
};

// Each number's count: n of N, and its share. Beside #1's total, how they came and Plaid's bank
// connections used; beside #4's, where they joined.
export function countWords(view: {
  counts: GateOneCounts;
  slots: { used: number; limit: number };
}): Record<GateOneNumber, string> {
  const { counts } = view;
  const { linked, waitlist, ownAi } = counts;
  const places = (Object.keys(PLACES) as WaitlistFrom[])
    .map((place) => `${waitlist.from[place]} ${PLACES[place]}`)
    .join(", ");
  return {
    linked: `${linked.people} (${linked.plaid} through Plaid, ${linked.uploadOnly} by statement upload only; ${bankConnectionsLine(view.slots)})`,
    approved: share(counts.approved.approved, counts.approved.cohort),
    active: share(counts.active.active, counts.active.cohort),
    waitlist: `${share(waitlist.joined, waitlist.linked)}: ${places}`,
    members: share(counts.members.paid, counts.members.linked),
    ownAi: ownAi
      ? `${share(ownAi.saidYes, ownAi.asked, " asked")}, asked on ${ownAi.askedOn}`
      : "No entry yet",
  };
}

export function countingWords(view: {
  startDay: string;
  gateDay: string;
  final: boolean;
  started: boolean;
}): string {
  const through = `Counting from ${view.startDay} through ${addDays(view.gateDay, -1)}`;
  if (view.final)
    return `${through}. The gate day, ${view.gateDay}, has come: this is the verdict.`;
  if (!view.started) return `${through}. Counting starts on ${view.startDay}.`;
  return `${through}, with the verdict on the gate day, ${view.gateDay}.`;
}

// The pass rule's answer: "as of today" before the gate day, the verdict on it.
export function passWords(
  view: { final: boolean; gateDay: string; met: GateOneMet; pass: GateOnePass },
  config: GateOneConfig,
): string {
  const when = view.final ? `The verdict on ${view.gateDay}` : "As of today";
  const verdict = view.pass.passes ? "Gate 1 passes" : "Gate 1 doesn't pass";
  const two = view.met.approved ? "#2 is met" : "#2 isn't met";
  const { othersMet, others } = view.pass;
  const needs = config.canPassWithLinkedMissed ? "#2" : "#2, #1";
  return `${when}: ${verdict}. ${two}, and ${othersMet} of the other ${others.length} ${othersMet === 1 ? "is" : "are"} met; it needs ${needs} and ${config.othersNeeded} of them.`;
}

const counts = (yes: boolean) => (yes ? "counted" : "not counted");

// The lines under the numbers: #1's uploads and Plaid's trial links, #2's other answers and #3's
// digest-only people, each of #2's and #3's out of the people that number counts.
export function sideLines(view: { counts: GateOneCounts }, config: GateOneConfig): string[] {
  const { linked, approved, active } = view.counts;
  const tenth = linked.tenthPlaidLinkAt;
  return [
    `#1: ${linked.uploaders} uploaded a statement since the start day. ` +
      (tenth
        ? `Plaid's ${PLAID_TRIAL_ITEM_LIMIT} trial links were used on ${isoDay(tenth)}, so uploads count from then.`
        : `Uploads count once Plaid's ${PLAID_TRIAL_ITEM_LIMIT} trial links are used.`),
    `#2, of the ${approved.cohort} at least ${config.approveWithinDays} days past their first link: did it themselves (not counted): ${approved.didItThemselves}; practice sweep yeses (${counts(config.practiceSweepYesesCount)}): ${approved.practice}; approvals of AI proposals (${counts(config.aiProposalApprovalsCount)}): ${approved.aiProposals}.`,
    `#3, of the ${active.cohort} at least ${config.activeToDay} days past their first link: active only through a digest click: ${active.clickOnly}.`,
  ];
}

// What each number counts, and the pass rule, in plain words built from the config.
export function definitions(config: GateOneConfig): { name: string; words: string }[] {
  const names = numberNames(config);
  const target = targetWords(config);
  const days = config.approveWithinDays;
  const others = config.ownAiCountsTowardThree ? 5 : 4;
  return [
    {
      name: names.linked,
      words: `Real people who linked a real bank through Plaid (not the demo bank), dated by their first link and counted when that is on or after the start day. Once Plaid's ${PLAID_TRIAL_ITEM_LIMIT} trial links are used, a statement upload from then on counts too (not a positions file). They stay counted after a disconnect. Never counted: trial people, the team (admins, ADMIN_EMAILS, FOUNDER_EMAILS) and people whose only links are to the demo bank. Target: ${target.linked}.`,
    },
    {
      name: names.approved,
      words: `Of linked users at least ${days} days past their first link, those who said yes to a move Jane makes, in the mode their account is in, within those ${days} days and didn't undo it. A standing rule's or autopilot's answers don't count. "Show me how", "I'll do it myself" and Mark done are the did-it-themselves line, which doesn't count. Practice sweep yeses are ${counts(config.practiceSweepYesesCount)}; approvals of AI proposals are ${counts(config.aiProposalApprovalsCount)}. Target: ${target.approved}.`,
    },
    {
      name: names.active,
      words: `Of linked users at least ${config.activeToDay} days past their first link, those who opened the app (a page view or their own action) or clicked through a digest on days ${config.activeFromDay} to ${config.activeToDay} after it. Emails Jane sends, the email-open pixel, a standing rule's or autopilot's answers and what a person's AI does through a grant don't count. Target: ${target.active}.`,
    },
    {
      name: names.waitlist,
      words: `Of linked users, those who joined the Jane Cash waitlist. Target: ${target.waitlist}.`,
    },
    {
      name: names.members,
      words: `Of linked users, those who paid for a founding membership. Live payments only: a Reserve doesn't count, and Stripe's test-mode payments are never recorded. Target: ${target.members}.`,
    },
    {
      name: names.ownAi,
      words: `Of the linked people the founders asked in conversation, those who said they'd let their own AI act on a Jane account, from the founders' latest entry. It isn't a share of all linked users. Target: ${target.ownAi}.`,
    },
    {
      name: "Pass rule",
      words: `Gate 1 passes when #2 is met and at least ${config.othersNeeded} of the other ${others} are${config.ownAiCountsTowardThree ? "" : " (#6 doesn't count toward them)"}${config.canPassWithLinkedMissed ? "" : ", and #1 is met"}. A share with nobody to count yet isn't met. Days are UTC days: counting runs from the start day through the day before the gate day, and the gate day gives the verdict. #6 is the exception: the verdict takes the latest entry asked on or before the gate day and saved by the end of it, so an entry saved after the gate day doesn't change the verdict.`,
    },
  ];
}
