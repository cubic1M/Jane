// Gate 1 (spec step 299): the company's gate, which decides whether a partner is signed. Not a CI
// gate in docs/gates.md. Its six numbers, their targets, the days they are counted over and the pass
// rule, for the block on /admin/metrics (src/lib/gate-one.ts). Each choice still open to the
// founders is one line here, so changing it is a one-line change. Not in src/config/retention.ts,
// which is about deleting data.

export type GateOneConfig = {
  // The first day counted and the gate day, "YYYY-MM-DD", as UTC days, the start day first: counting
  // starts at the start day's 00:00 UTC and runs up to the gate day's 00:00 UTC; from the gate day
  // on, the block gives the verdict on those days. The founders set both; until they do, the block
  // shows no numbers.
  startDay: string | null;
  gateDay: string | null;
  // #1 is a count of people. The other five are shares, in whole percent.
  linkedTarget: number;
  shareTargets: {
    approved: number;
    active: number;
    waitlist: number;
    members: number;
    ownAi: number;
  };
  // #2: a yes counts within this many days of the person's first link.
  approveWithinDays: number;
  // #3: active on any of these days after the first link, both ends counted.
  activeFromDay: number;
  activeToDay: number;
  // The pass rule: #2 met, and at least this many of the other numbers.
  othersNeeded: number;
  // Still the founders' call (spec step 299). As written: #6 counts toward the others, and Gate 1
  // can pass with #1 missed.
  ownAiCountsTowardThree: boolean;
  canPassWithLinkedMissed: boolean;
  // A yes to a practice sweep move (step 300) counts toward #2: Cameron's answer (2026-12-18), which
  // the spec still lists as the founders' call. Either way such yeses show on a line of their own.
  practiceSweepYesesCount: boolean;
  // Approvals of AI proposals show on a line of their own and don't count until the founders say.
  aiProposalApprovalsCount: boolean;
  // The most people one #6 entry may say were asked: the form refuses more, as a typing slip.
  ownAiMostAsked: number;
};

export const GATE_ONE: GateOneConfig = {
  // Cameron's answer (2026-12-19): counting starts on Jan 1, 2027. The gate day is eight weeks on,
  // in the spec's late February; moving it is this one line.
  startDay: "2027-01-01",
  gateDay: "2027-02-26",
  linkedTarget: 100,
  shareTargets: { approved: 40, active: 30, waitlist: 20, members: 5, ownAi: 25 },
  approveWithinDays: 14,
  activeFromDay: 23,
  activeToDay: 30,
  othersNeeded: 3,
  ownAiCountsTowardThree: true,
  canPassWithLinkedMissed: true,
  practiceSweepYesesCount: true,
  aiProposalApprovalsCount: false,
  ownAiMostAsked: 10_000,
};
