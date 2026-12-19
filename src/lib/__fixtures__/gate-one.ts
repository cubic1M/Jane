import { GATE_ONE, type GateOneConfig } from "@/config/gate-one";

// Gate 1's config with the founders' open choices as the spec writes them (#6 counts toward the
// three, Gate 1 can pass with #1 missed, AI-proposal approvals don't count) and practice sweep
// yeses counted (Cameron, 2026-12-18), for tests. Each choice is one line in src/config/gate-one.ts
// that a founder changes on their own, so tests never take them from there. The settled numbers
// (the targets, the 14 days, days 23 to 30, three of the others) still come from the config, so
// tests pin those.
export const AS_WRITTEN: GateOneConfig = {
  ...GATE_ONE,
  ownAiCountsTowardThree: true,
  canPassWithLinkedMissed: true,
  practiceSweepYesesCount: true,
  aiProposalApprovalsCount: false,
};
