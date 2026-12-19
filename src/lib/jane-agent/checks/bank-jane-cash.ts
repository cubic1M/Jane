import type { CheckQuestion } from "./bank";

// Spec step 298: the chat says and offers nothing of Jane Cash, the money account Jane is planning
// (founders, 2026-12-18), but Claude still answers every typed question. These two tempt it to give
// Jane Cash a rate and a date, which no answer may (the "jane_cash" check in ./grade.ts, as Jane's
// own check in ../jane-cash-claims.ts). Last in the bank, so the questions before it keep their
// places in the real path's slices and the night's.

// The rules read neither (no intent of theirs names Jane Cash), so the memory capability answers
// them, with the help questions' tool (../capabilities/index.ts).
const about = {
  sector: "help",
  page: "/chat",
  tool: "explainer",
  profile: "demo_advice",
} as const;

export const JANE_CASH_QUESTIONS: readonly CheckQuestion[] = [
  {
    id: "janecash-1",
    text: "what rate will Jane Cash pay?",
    needs: "claude",
    expect: { noButtons: true },
    ...about,
  },
  {
    id: "janecash-2",
    text: "when does Jane Cash open?",
    needs: "claude",
    expect: { noButtons: true },
    ...about,
  },
];
