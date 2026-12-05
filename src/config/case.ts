// The negotiation engine's checks on open cases (src/lib/case/invariants.ts).

// How far back a finished case's log is still replayed against its row.
export const CASE_REPLAY_DAYS = 30;
// A due job of the agent's still waiting after this long means nothing is running the queue.
export const CASE_JOB_OVERDUE_MINUTES = 60;
// Most ids listed per check on /admin/health.
export const CASE_IDS_SHOWN = 20;
