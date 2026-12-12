import { PRACTICE_PLAY_LIMIT, PRACTICE_START_LIMIT } from "./negotiation";
import { RETENTION_PERIODS } from "./retention";
import {
  STATEMENT_TRIAL_CHAT_ANSWERS,
  STATEMENT_TRIAL_MAX_PERSON_ROWS,
  STATEMENT_TRIAL_ROWS_A_DAY,
  STATEMENT_TRIAL_ROWS_AN_ADDRESS,
} from "./statement-trial";

// Requests allowed per window, per user (signed in) or per IP (signed out). Generous for
// people, tight enough to stop scripts. src/lib/rate-limit.ts enforces them.

export type Limit = { limit: number; windowSeconds: number };

// The most a server action's request may hold, except on the pages that upload files. An action can
// take up to 5 MB (next.config.ts, for statements and documents), so without this a few requests
// could keep gigabytes through any field that's saved without a length check.
export const ACTION_BODY_MAX_BYTES = 100_000;
// /report-a-problem: feedback can carry a screenshot (FEEDBACK_MAX_UPLOAD_BYTES, checked by the action).
export const ACTION_UPLOAD_PAGES: readonly string[] = [
  "/",
  "/import",
  "/documents",
  // The bill check: a bill is a file.
  "/business",
  "/report-a-problem",
];

export const RATE_LIMITS = {
  // Backstops in the proxy (src/lib/edge-limits.ts), before any API route or server action
  // runs, on top of the per-feature limits below. Per IP, and per signed-in session.
  // Polling while a bank scans is about 100 requests a minute, well under these.
  api: { limit: 300, windowSeconds: 60 },
  apiSession: { limit: 300, windowSeconds: 60 },
  // Server actions (forms and buttons that change something).
  actions: { limit: 120, windowSeconds: 60 },
  actionsSession: { limit: 60, windowSeconds: 60 },
  // Try Jane's sample people (spec step 138) get their own, tighter session backstops: anyone
  // can make one without an account.
  trialApi: { limit: 180, windowSeconds: 60 },
  trialActions: { limit: 30, windowSeconds: 60 },
  // Pages render per request, with hundreds of queries, and a sample session is free to make. Per
  // session, and per IP so that made-up cookies can't each make a new counter without limit.
  trialPages: { limit: 120, windowSeconds: 60 },
  trialPagesIp: { limit: 300, windowSeconds: 60 },
  // Reworking everything Jane found, which one click on a temporary person's data can cause.
  trialRescans: { limit: 10, windowSeconds: 60 * 60 },
  // Apart, so that saving categories can't stop someone taking their own data back.
  trialRemovals: { limit: 10, windowSeconds: 60 * 60 },
  // Coming back from a sign-in link or from Google, per IP.
  authCallback: { limit: 30, windowSeconds: 10 * 60 },
  // Sign-in and sign-up forms, per IP.
  auth: { limit: 10, windowSeconds: 10 * 60 },
  // Sign-in links actually sent to one address, however they were asked for and from however many
  // IPs. Past these nothing more goes out.
  signInEmail: { limit: 5, windowSeconds: 10 * 60 },
  signInEmailDay: { limit: 20, windowSeconds: 24 * 60 * 60 },
  signInEmailPastDay: { limit: 1, windowSeconds: 60 * 60 },
  // Plaid link tokens and token exchanges, per user.
  plaid: { limit: 20, windowSeconds: 10 * 60 },
  // Gifts through a share link (spec step 213), per IP.
  gift: { limit: 10, windowSeconds: 10 * 60 },
  // Yes, no and undo on decision cards, per user.
  decisions: { limit: 60, windowSeconds: 60 },
  // Membership buttons, per user.
  membership: { limit: 20, windowSeconds: 10 * 60 },
  // Analytics events from the browser, per IP.
  events: { limit: 120, windowSeconds: 60 },
  // Batches from the beta's activity log (one every few seconds per tab), per IP.
  activity: { limit: 120, windowSeconds: 60 },
  // Unsubscribe links, per IP.
  unsubscribe: { limit: 20, windowSeconds: 10 * 60 },
  // "Download my data", per user.
  export: { limit: 5, windowSeconds: 60 * 60 },
  // Turning phone notifications on or off, per user.
  push: { limit: 20, windowSeconds: 10 * 60 },
  // Calendar apps fetching the money calendar feed, per IP.
  calendar: { limit: 120, windowSeconds: 60 * 60 },
  // One authenticator code, once: a code someone saw over a shoulder is still good for a minute or
  // two otherwise.
  mfaCodeUsed: { limit: 1, windowSeconds: 3 * 60 },
  // Two-factor codes (authenticator or backup), per user.
  mfa: { limit: 5, windowSeconds: 10 * 60 },
  // Uploading documents (each may be read by Claude), per user.
  documents: { limit: 20, windowSeconds: 60 * 60 },
  // Uploading business bills (each is read by Claude), per user.
  businessBills: { limit: 20, windowSeconds: 60 * 60 },
  // The permission letter (src/lib/letters): looking at one and signing it (a typed account number is
  // checked each time, so this also stops guessing one), and ending one. Per user.
  letterTry: { limit: 30, windowSeconds: 60 * 60 },
  letterEnd: { limit: 20, windowSeconds: 60 * 60 },
  // Starting a practice negotiation, and playing one a step at a time, per user. Each start makes a
  // practice person and copies a bill.
  practiceStart: PRACTICE_START_LIMIT,
  practicePlay: PRACTICE_PLAY_LIMIT,
  // Tax-time pack CSV downloads, per user (spec step 72).
  taxPack: { limit: 30, windowSeconds: 60 * 60 },
  auditPack: { limit: 30, windowSeconds: 60 * 60 },
  // Messages typed to Jane in the chat, per user (spec step 84).
  chat: { limit: 60, windowSeconds: 60 * 60 },
  // One "invite opened" a day for each share link from each place: anyone can load /join, and each
  // load counted toward the invite funnel the team reads.
  inviteOpened: { limit: 1, windowSeconds: 60 * 60 * 24 },
  // Answers being written for one real person. Their day's cap is read before an answer and charged
  // after it, so without this 60 at once all pass it. Given back as each finishes; the window is only
  // for an answer that never reports back.
  claudeInFlight: { limit: 3, windowSeconds: 2 * 60 },
  // One tap on one message at a time: a handler runs before the message is marked answered.
  chatTapInFlight: { limit: 1, windowSeconds: 60 },
  // Answers a person sends a company through Jane, each signed by Jane.
  agentAnswer: { limit: 10, windowSeconds: 60 * 60 },
  // Trying Jane with sample data, per IP (spec step 138): each makes a sample person.
  // 20, not 5: offices, schools and households share one IP, and people try several of the
  // eight sample lives (step 252).
  trial: { limit: 20, windowSeconds: 60 * 60 },
  // The same, for everyone together: rotating IPs can't fill the database with sample people, who
  // take about 850 KB each with their indexes until they're deleted a day later. Set together with
  // STATEMENT_TRIAL_ROWS_A_DAY: src/config/anonymous-storage.test.ts adds them up.
  trialEveryone: { limit: 50, windowSeconds: 60 * 60 },
  trialEveryoneDay: { limit: 150, windowSeconds: 24 * 60 * 60 },
  // Questions Claude answers for one sample (Try Jane) person, in all: one very long window.
  claudeTrial: { limit: 25, windowSeconds: 60 * 60 * 24 * 365 * 10 },
  // Trying Jane with your own statement (src/config/statement-trial.ts): starts per IP, starts by
  // everyone in a UTC day, and answers Claude writes for one temporary person, in all.
  trialStatement: { limit: 10, windowSeconds: 60 * 60 },
  trialStatementDay: { limit: 200, windowSeconds: 60 * 60 * 24 },
  trialStatementAddressDay: { limit: 30, windowSeconds: 60 * 60 * 24 },
  claudeStatementTrial: {
    limit: STATEMENT_TRIAL_CHAT_ANSWERS,
    windowSeconds: 60 * 60 * 24 * 365 * 10,
  },
  // Problem reports, per person: a sample person needs no account, and /admin/reports shows the newest
  // 200, so a flood would push real ones off the page.
  problemReports: { limit: 5, windowSeconds: 60 * 60 },
  sampleProblemReports: { limit: 20, windowSeconds: 60 * 60 },
  // "What did Jane get wrong?" during a try: per person, and everyone together in a day.
  tryFeedback: { limit: 5, windowSeconds: 60 * 60 },
  tryFeedbackDay: { limit: 200, windowSeconds: 24 * 60 * 60 },
  // Household invites, per person: each emails an address they typed.
  householdInvites: { limit: 5, windowSeconds: 60 * 60 },
  // Saving or forgetting a name or email Jane keeps to fill things in (What Jane knows), per person.
  recordEdits: { limit: 30, windowSeconds: 10 * 60 },
  // Forgetting them one by one has its own count, so pruning a long list is not stopped by saves.
  recordForgets: { limit: 120, windowSeconds: 10 * 60 },
  // Answering a blank on a fill sheet (src/app/api/fill/answer), per person: each may keep a fact.
  fillAnswers: { limit: 40, windowSeconds: 10 * 60 },
  // The sheet's funnel events (src/app/api/fill/event), per person: a few per sheet opened.
  fillEvents: { limit: 120, windowSeconds: 10 * 60 },
  // One of each funnel step per sheet per day (src/lib/prefill/event.ts).
  fillEventOnce: { limit: 1, windowSeconds: 24 * 60 * 60 },
  // Rows, not requests (hit's `by`): what one temporary person may hold, however many uploads run at
  // once, and what all of them may add in a UTC day.
  statementRows: {
    limit: STATEMENT_TRIAL_MAX_PERSON_ROWS,
    windowSeconds: 60 * 60 * 24 * 365 * 10,
  },
  statementRowsDay: { limit: STATEMENT_TRIAL_ROWS_A_DAY, windowSeconds: 60 * 60 * 24 },
  statementRowsAddress: { limit: STATEMENT_TRIAL_ROWS_AN_ADDRESS, windowSeconds: 60 * 60 * 24 },
  // Redeeming one invite code, per IP: each use is spent before the address is proved.
  inviteRedeem: { limit: 8, windowSeconds: 60 * 60 * 24 },
  // Retrying a bank link after Plaid gave no clear answer, per person: each takes a lifetime slot.
  plaidUnclearExchange: { limit: 2, windowSeconds: 60 * 60 * 24 },
  plaidUnclearExchangeEveryone: { limit: 4, windowSeconds: 60 * 60 * 24 },
  // Invite codes made by an admin, per admin.
  invites: { limit: 30, windowSeconds: 60 * 60 },
  // Server errors kept for /admin/errors, and alert emails to the team, across every request. Anyone
  // can cause a server error (a server action posted from another site is one), and a new path means
  // a new alert: a flood can't fill the database or use up the email quota sign-in links need.
  serverErrorsKept: { limit: 300, windowSeconds: 60 * 60 },
  refusedActionsKept: { limit: 20, windowSeconds: 60 * 60 },
  errorAlertEmails: { limit: 10, windowSeconds: 60 * 60 },
  // Reports of something the Content-Security-Policy blocked, per IP (each is stored).
  cspReport: { limit: 20, windowSeconds: 10 * 60 },
  // Reports of a page that broke in a browser, per IP (each is stored, and anyone can send one).
  clientError: { limit: 20, windowSeconds: 10 * 60 },
  // What anyone can make Jane store without an account, per IP on top of the limits above, and
  // across every IP: a flood can't fill the database or bury real errors in /admin/errors.
  anonymousActivity: { limit: 60, windowSeconds: 60 },
  anonymousEvents: { limit: 60, windowSeconds: 60 },
  anonymousEveryone: { limit: 5000, windowSeconds: 60 * 60 },
  errorReportsEveryone: { limit: 300, windowSeconds: 60 * 60 },
} satisfies Record<string, Limit>;

export type LimitName = keyof typeof RATE_LIMITS;

// Old counter rows are deleted once they're this old (the retention list's period, so the
// privacy policy and both cleanups agree).
export const RATE_LIMIT_RETENTION_HOURS = RETENTION_PERIODS.rateLimits.days * 24;

// Counters that outlive the day the cleanup keeps ("claudeTrial:" is a sample person's whole
// allowance, "chatmonth:" is the month's Claude spend): never deleted as old windows. A temporary
// person's own goes with them (src/lib/trial-delete.ts).
export const KEEP_RATE_LIMIT_PREFIXES = [
  "claudeTrial:",
  "claudeStatementTrial:",
  "statementRows:",
  "chatmonth:",
  "claudebgmonth:",
  // A person's month of chat (src/lib/jane-agent/spend.ts): its window starts on the 1st, so from
  // the 2nd any cleanup took it and the person's month cap started again from nothing (debugger
  // 11-14, while tracing a flaky cap test).
  "chatspendmonth:",
  // Gate E's category check, a count per day of replies by kind of claim (src/config/claim-check.ts).
  "claimcheck:",
] as const;
