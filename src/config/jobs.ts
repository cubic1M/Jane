// Background jobs (src/lib/jobs.ts).

import type { JobKind } from "@/lib/jobs";

// A job is tried this many times before it's marked failed.
export const JOB_MAX_ATTEMPTS = 5;
// Minutes to wait before each retry (after the 1st, 2nd, ... failure). The daily jobs and
// the next job someone starts pick up whatever is due.
export const JOB_BACKOFF_MINUTES: readonly number[] = [1, 5, 30, 120, 720];
// A job still "running" after this long is assumed lost (the server stopped) and retried.
export const JOB_STUCK_MINUTES = 15;
// Most jobs run in one go.
export const JOB_BATCH = 20;
// How long a daily cron spends on due jobs before moving on (the rest wait for the next runner),
// so a long queue can't push the cron past its limit (debugger 10-31).
export const CRON_JOBS_BUDGET_MS = 60_000;
// Longest error message kept.
export const JOB_ERROR_LENGTH = 500;

// How long past the runner's budget a job it started may take. Under the daily job's reserve for
// finishing a run (CONTROLLER_RUN_RESERVE_MS), so a job started late still gets to finish.
export const JOB_GRACE_MS = 50_000;

// What the minute's clock runs (src/lib/case/tick.ts): the agent's own steps, and no other kind.
export const TICK_JOB_KINDS: readonly JobKind[] = [
  "agent_step",
  "agent_send",
  "agent_reply",
  "agent_simulated_reply",
  "voice_simulated_result",
  "find_support_contact",
];
// How long a tick spends starting due jobs; one started late may still finish (JOB_GRACE_MS).
export const TICK_BUDGET_MS = 20_000;
