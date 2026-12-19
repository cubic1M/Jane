# The permission core

Every move on a person's Jane account passes through one place: `src/lib/connectors/`. Nothing
moves without the person's yes on that exact move and amount, every lock open, and, for a move an
AI proposed, that AI's live grant. Spec step 309 brought it back by the founders' decision of
2026-12-18, reversing part of Lean cut 8 (#2473): the code is b4adeb942's, cut to the account.

**Today it moves nothing.** No real adapter exists, none is registered at all (step 302's Alpaca
sandbox adapters are built, and only tests and a founder's sandbox run hand them in; the practice
twin comes in step 300), every real-money lock is shut in code, and the core's own switch isn't
there yet, so it is off everywhere. The tests open each lock with a mock, and only there.

## The locks

A real move runs only when every one of these is open. Each is a constant in code, never an env
var, except the two kill switches, which only stop things.

| Lock | Where | Shut means |
| --- | --- | --- |
| The core's own switch | `PERMISSION_CORE` in `src/config/real-money.ts`, read by `coreOn` (`registry.ts`) as `{ production, local }` by `NODE_ENV`. **Not there yet**: Cameron adds it (step 308's rule), and until then the core is off everywhere | Everyone is refused, at a twin or a sandbox too: `off` for the person an adapter is for, and the wrong person's own reason before that; allowing an adapter and saying yes answer 404 |
| `REAL_CONNECTORS` | `src/config/real-money.ts`, an empty list | A real adapter not listed is refused (`switched_off`) |
| `CONCIERGE_ACTIONS.realAccounts` | `src/config/concierge.ts` | Jane acts on no real account (`no_real_actions`) |
| `REAL_MONEY_MOVEMENT` | `src/config/real-money.ts` | A real adapter that moves money is refused (`no_real_money`), at plan and again just before acting |
| `REAL_TRADING` | `src/config/real-money.ts` | A real adapter that places orders is refused (`no_real_trading`) |
| `HUMAN_REVIEW_READY` | `src/config/real-money.ts` | A personalized investment or tax recommendation, an AI's proposed buy included, is refused for a real person (`needs_review`), at plan, yes and run. Sample data isn't held back |
| `KILL_CONNECTORS` | env or the ops store (`docs/incident.md`); the reduce secret may turn it on. The core reads the store itself (`freshSwitches`, at most every few seconds) before every plan, yes, run and consent, and for both pages, so a switch thrown from `/admin/health` applies with nothing else having read it | Every adapter stops (`killed`). Cancelling a move and revoking still work |
| `CONNECTORS_KILLED=id,id` | env | Those adapters stop (`killed`) |

`src/config/connectors.ts` declares none of them: it re-exports step 308's and holds the caps and
the words. Nothing reads `CONNECTORS` any more, and nothing in the core reads the environment for
a switch: `core-switch.test.ts` lists the only two files of the core that name it (`registry.ts`,
for `NODE_ENV` and the adapters `CONNECTORS_KILLED` stops, and `status.ts`, for which key names
are set and who each adapter is open to, as `/admin/connectors` shows them), and holds every
caller to asking `coreOn()` with no environment of its own. A file that starts to read it (step
302's adapter, for its keys) is added to that list.

## Who reaches what

`whyUnavailable` (`src/lib/connectors/registry.ts`) answers for one adapter and one person, in this
order: **who the person is, the trial check first**, before any switch is read; then the core's
switch; then the kill switches; then, for a real adapter only, the real-money locks. So no switch,
on or off, opens anything more to a trial person, and the wrong person gets the same answer
whatever is on. At b4adeb942 the sandbox check came before the trial check, which was harmless only
while the sandbox adapters called nobody.

| Adapter's `reach` | Trial person (sample data) | Someone trying Jane with their own statement | Sample person | Real person |
| --- | --- | --- | --- | --- |
| `none`: a twin that calls nobody | Yes | No (`trial`) | Yes | No (`sandbox_for_samples`) |
| `sandbox`: a partner's sandbox | No (`trial`) | No (`trial`) | Yes | No (`sandbox_for_samples`) |
| `real` | No (`trial`) | No (`trial`) | No (`real_for_real`) | Only with every lock above open (none is real) |

A twin or a sandbox on sample data has no real-money lock in front of it, since nothing there is
real: only the core's switch and the kill switches. Its moves are marked `simulated`.

The trial rule is held twice more behind `whyUnavailable`, by the person's id alone, which never
changes (`trialCantReach` in `gate.ts`): the lock never lets an adapter that calls anybody act for a
trial person, whatever grant is open; a partner's own client refuses the same way (`grantedMove`)
in every method but the reads it names; and `cancelAction` never asks a partner to take back a
trial person's move. So a row forged for a trial person reaches no company's sandbox, by a run or
by a cancel. A named read runs with no grant, so who it is for is the caller's to check
(`gate.ts`, below).

## The pieces

- **`src/config/connectors.ts`**: the caps (`CONNECTOR_ACTION_CAP_CENTS`, `CONNECTOR_DAILY_ACTIONS`,
  `CONNECTOR_DAILY_CENTS`, `CONNECTOR_HOLD_MINUTES`, `CONNECTOR_PLAN_HOURS`,
  `CONNECTOR_STUCK_MINUTES`), the scopes and their words (`CONSENT_SCOPES`, `EXACT_TEXT_SCOPES`)
  and the kinds of consent (`CONSENT_KINDS`).
- **`types.ts`**: what an adapter is: its scopes, its `reach`, whether it moves money or trades,
  whether it recommends, its key names (for `/admin/connectors`, by name only), and its methods:
  `prefill`, `prepare`, `guard`, and the acting `act` and `cancel`.
- **`gate.ts`**: the lock. An adapter's `act` and `cancel` work only inside a grant naming the
  person, the move, the adapter and, for a move an AI proposed, that AI's grant. A partner's own
  client (opening an account, linking a bank, releasing or cancelling a transfer, enrolling in the
  sweep, placing or cancelling an order) is wrapped with `gatedPartner`, deny by default: every
  method it has, its own and its class's, works only inside a grant naming the partner, and takes
  the move's id from the grant for its idempotency key. Only the reads the partner names answer
  with no grant (`gatedPartner(id, client, { reads: [...] })`: the list names reads, never the
  acting methods, and a bare list is refused, by the compiler and when the wrapper is made, so
  acting methods listed by mistake never become reads). So a method added later, the client's own
  request method and one nobody thought of as acting are shut until someone names them. Nothing
  but its methods, by name, is on the wrapper: not a field (a key it holds), not a getter, not a
  namespace of further methods, and nothing the language calls for itself (`then`, `toJSON`,
  `toString`, `valueOf`, anything under a symbol), so logging or awaiting the wrapper runs none of
  the client's code. The wrapper is an object of its own, with the client nowhere behind it; code
  holding the client itself could still act around it. Only the pipeline hands a grant out: around
  the adapter's `act`, and around its `cancel` at the partner (`registry.test.ts` reads the source
  for exactly those two calls, and `callers.test.ts` for who calls the pipeline). Inside a grant or
  not, it never acts for a trial person through an adapter that calls anybody. `gatedPartner` is
  never for the simulated seams (`standInPartner`, `simulatedBrokerage`), which many callers use
  with no grant and which reach nobody.
  **For step 302:** Alpaca's client is made and wrapped in one expression and only the wrapped one
  is exported; it has one method of its own, by name, for each thing it does (a client shaped
  `client.orders.create` has nothing on the wrapper); and each read it names is read in review,
  since a named read runs with no grant: it changes nothing at the partner and hands back data,
  never the client or a part of it. With no grant the lock doesn't know who a read is for, so the
  code that calls one holds the trial rule: a trial person reaches no company's sandbox, by a read
  either. Step 302's client (`src/lib/connectors/alpaca/api.ts`) names two: `aprTiers`, Alpaca's
  tier names for the sweep, read in the funding adapter's act, inside the grant and after every
  check (an AI grant's limits and the daily caps included), so never for a trial person; and
  `openStream`, the event streams the events cron reads, about no one person. The founders' local
  contract run (`npm run connectors:contract`) reads both too, about no person: the accounts it
  opens are a test identity's.
- **`registry.ts`**: the registered adapters, each checked against its own definition and wrapped
  by the gate (none yet; the tests' twins are in `__fixtures__/`), and `whyUnavailable`.
- **`consent.ts`**: the consent record (below): a person's consent to an adapter, an AI's grant,
  revoking either, and what the settings page shows.
- **`pipeline.ts`**: the only way anything moves (below).
- **`stuck.ts`** and **`status.ts`**: `/admin/connectors`.

## Alpaca's sandbox credentials (step 302)

Alpaca's broker dashboard (API/Devs > Credentials) gives one of two kinds of credentials. Both go
in the same two variables. A third one, which holds no secret, says which kind they are:

| Variable | Client credentials (what the dashboard gives now) | Legacy keys |
| --- | --- | --- |
| `ALPACA_BROKER_KEY_ID` | The Client ID | The key ID |
| `ALPACA_BROKER_SECRET_KEY` | The client secret | The secret key |
| `ALPACA_BROKER_AUTH` | Empty | `legacy` |

The values can't say which kind they are: a client ID is 20 to 32 of A-Z and 0-9, and so is a key
ID. So the setting says it. Empty means client credentials, the kind Alpaca recommends. Any other
value sends nothing (`NOT_CONFIGURED`), and the events cron, which reads the setting the same way,
does nothing. The client reads all three where it is handed its environment
(`src/lib/connectors/alpaca/api.ts`, "Signing in"; Alpaca's Authentication page, read 2026-12-19).

- **Client credentials.** The client trades the Client ID and secret for a token at Alpaca's
  sandbox auth host, then sends the token to the Broker API. The secret goes only in that
  request's form body, never in a header or a URL. A token lasts 15 minutes. The client keeps it
  in memory, one per pair of values, and uses it until a minute before it runs out. Calls made at
  once while there is none share one token request. A token request that fails is forgotten, so
  the next call asks again. When the Broker API answers 401, the client gets one new token and
  sends the call once more. A second 401 is the answer. So is a 401 for a token got that way: the
  client keeps that token until it runs out. So credentials the Broker API keeps refusing cost at
  most two token requests per token, never one per call.
- **Legacy keys** go to the Broker API as HTTP Basic auth, as before. A 401 is the answer.
- **What never leaves.** The secret and the token are never logged, returned, stored, or put in an
  error or a URL. An error carries an HTTP status and a code of ours, never Alpaca's words:
  `NO_TOKEN` when the auth host gave no token. Then the Broker API never got the call, or refused
  it with a 401, so a buy that ends in `NO_TOKEN` was not placed, and is never looked up as one
  that may have been.
- **Sandbox hosts only.** `guardedFetch` (`src/lib/connectors/contract/guard.ts`) is the only
  fetch. It lets through the Broker API's sandbox host and the sandbox auth host, and nothing else.

**The contract check.** A founder runs `npm run connectors:contract` on their own machine, never in
CI. It reads the three variables from `.env.local` on that machine. A value there wins over one in
`.env`, where a copy of `.env.example` holds empty ones, and a value set in the shell wins over
both. When its first read fails with a 401 or 403 from either host, the run stops at once, with
"check the two keys". Any other refusal from the auth host stops it too, with its HTTP status:
nothing gets through without a token. A read that worked goes on, even after a 401 the client got
past with a new token. A setting it doesn't know stops it before anything is sent.

## The consent record

One table holds every permission on the account: `connector_consents`, told apart by `kind`
(`CONSENT_KINDS`): a person's consent to an adapter (`connector`), a partner's agreement, a row per
document (`agreement`), an AI's grant, a row per person and AI (`grant`), and step 301's opt-in
(`opt_in`). Migration `20270611000000_connector_grants` only added to it: `kind` (default
`connector`, so an old row is never read as a grant), `grantee`, `agreement_revision`,
`max_move_cents`, `max_day_cents`, `max_moves_per_day`, `expires_at` and `revoked_reason`, plus
`connector_actions.grant_id` for who proposed a move. Its `NOT VALID` checks hold that a new kind
keeps its words and their version, an agreement where it was signed from and its revision, a grant
its AI and its end, and that no limit is negative.

- **The kinds are a list in code**, with a test, not a database check: a check widened later would
  have to be dropped, which the migration gate refuses.
- **Rows only ever gain `revoked_at` and a reason** (`revoked`, or `replaced` by new terms). New
  terms are a new row; one current row per person and adapter, and per person and AI. Rows leave
  only with the person (Delete all my data), and Download my data lists them.
- **One writer at a time for a person.** Adding a row takes a Postgres advisory lock first, inside
  its transaction (`oneWriter` in `consent.ts`), so several taps at once leave one current row and
  none fails. Without it two taps stamped each other's rows in no fixed order, which Postgres
  sometimes ended as a deadlock. A revoke takes the same lock, and so does the pipeline's last
  look before it writes a plan, takes a yes or acts (`lockedPermissions`, below): each of a
  person's permission changes has landed before that look or waits behind it. What runs under the
  lock uses the lock's own connection and no other.
- **Never a raw token, a partner's key, identity data** (a tax id, a date of birth, a document)
  **or the waitlist.** Step 307 adds how an AI's tokens are kept: hashed, never the token.
- **What a person agreed to**: each row keeps exactly what they were shown (`shown_text`), a
  version of it (a hash for an adapter's words; the approved version for a grant), and the IP
  address and browser they agreed from, which match the `signed_at`, `ip_address` and `revision` a
  partner asks for with an agreement. `/settings/connections` shows the words under "What you
  agreed to", current and revoked.
- **A legal scope is not Jane's words.** `ach_debit_authorization` (Nacha's debit authorization)
  is in `EXACT_TEXT_SCOPES`: an adapter asking for it must carry the partner's and counsel's
  approved text in `consentText`, stored word for word, or the consent is refused (`needs_text`),
  and an AI's grant never carries it. An AI's grant itself needs its approved words, or it is
  refused (`needs_text`). A partner's own agreements are `agreement` rows, not scopes: nothing in
  this step writes one, and the database refuses one without its words
  (`ck_connector_consents_words_kept`). Step 302 reads them for Alpaca's sandbox (the `agreement`
  column names which of Alpaca's documents a row is, sent with its `signed_at`, `ip_address` and
  `revision`), and only its tests write them; showing a partner's agreements to a person, in the
  partner's own text, waits for Cameron and counsel. No adapter is registered, so no approved text
  exists anywhere yet.

## An AI's grant

`grantAccess` gives one AI (by its client's host, for example `claude.ai`) what its terms say:
scopes, the most per move and per day in cents, the most moves a day, and an end date. Its limits
only narrow the pipeline's caps; a limit left empty keeps the cap. It reaches `planAction` only:
an AI can propose a move, and never answer or run one. The yes is the person's own, signed in, on
the settings page. Step 300 adds the one other yes: the person's own sweep rule, on simulated or
sandbox money only and within its limits, which no outside AI's grant can use.

**New terms** for the same AI are a new grant: in one transaction the old one is stamped `replaced`
and what it proposed that hasn't run is cancelled (`grant_replaced`), since it was proposed under
terms that no longer hold. A trial person gets no grant, whatever is on.

**Revoking** (`revokeGrant`, one tap on `/settings/connections`, whatever the switches say) is one
change, under the person's lock: its audit row first, the grant stamped revoked, and what it
proposed that hasn't run cancelled (waiting for a yes, or in its hold), all or none. Five taps at
once are one revoke. A move already at the partner is left to the partner's events and a cancel at
the partner while it allows. Revoking an adapter's consent does the same for the moves through
that adapter. Every filter in it names the person; it runs as the system only because the audit
row is the system's to write.

**The one gap that's left.** A run reads the consent and the grant for the last time under the
lock, just before the adapter is handed its grant. A revoke that lands after that look, while the
adapter is already acting, doesn't stop that run: the partner has the move, and its events or a
cancel at the partner settle it (`permission-lock.integration.test.ts` holds both sides).

## The pipeline

`src/lib/connectors/pipeline.ts`. The table is `connector_actions`; every move between statuses is
a compare-and-set on the status before it, so two taps, two job runners or a retry can't act twice.
Every step writes to `audit_log` (`connector_action_*`) and `analytics_events`.

| Step | What happens | Status after |
| --- | --- | --- |
| `planAction` | The adapter fills in the steps; nothing is sent. Needs the locks, the person's consent covering the adapter's scopes and the per-move cap; for an AI's proposal also its live grant, by that AI, covering the scopes, within its limits. The consent, the grant and its limits are read once more under the person's lock, in one change with the plan's row, so a grant revoked or replaced while the adapter prepared it writes nothing, and plans at once can't each count the others out of a grant's limits. Records who proposed it (`grant_id`). The caller's idempotency key returns the same plan, and refuses it for anything else; a `finding:` key is refused (`key_reserved`), since `undoApproval` cancels those | `awaiting_yes` |
| `answerAction` | The person's yes carries the amount and fingerprint they saw (SHA-256 of the adapter, kind, amount, details and who proposed it), and counts only if both match. Every check again, the grant's included, and the daily caps: the consent, the grant and the caps are counted under the person's lock in one change with the yes, so ten yeses at once never pass a cap. Queues an `account_move` job for after the hold. A no ends it. A yes that lost to a no or a cancel in another tab says what the move is now | `approved` or `declined` |
| Hold | `CONNECTOR_HOLD_MINUTES`: for money, the one undo window (below); 10 minutes otherwise. `cancelAction` cancels in Jane, whatever the switches say | `cancelled` |
| `executeAction` | The `account_move` job claims it (`approved` to `running`), then every check again as late as possible: the locks, who the person is, consent, the grant and its limits, the stored move unchanged since the yes, the caps, and the real-money locks once more. Last, under the person's lock: the consent, the grant and the caps again, and the move stamped as running now, so a second runner's count sees it (the cap that counts is the run's, with two runners too). Then the adapter acts inside the lock's grant, with `jane_<move id>` as the partner's idempotency key and the day it runs, the person's own (`src/lib/today.ts`). Not retried on failure: the partner may have acted | `succeeded`, `partner_pending`, `handed_off`, `refused` or `failed` |
| After | A partner's events move it on (`applyPartnerEvent`, step 302). `cancelAction` cancels at the partner while its `cancelUntil` allows, inside a grant of its own and with a key of its own (`jane_<move id>_cancel`, so a partner never answers it with the act's result, and two taps at once carry the same one), whatever the switches say (a cancel only takes back), and never for a trial person at an adapter that calls anybody | `succeeded`, `failed`, `reversed`, `undone` or `cancelled` |

`connector_execute` stays in `RETIRED_JOB_KINDS` (`src/lib/jobs.ts`): a job left under it is closed
as done and never runs anything.

**Stranded approvals (step 302).** The yes writes the move as approved and then queues its job, in
two writes: a crash between them leaves an approved move that nothing runs. It moves nothing, stays
on the person's page as in its hold and can be cancelled there. `requeueStranded`
(`src/lib/connectors/requeue.ts`) queues a job for each approved move with none, once its hold is
`CONNECTOR_STUCK_MINUTES` past (never a trial person's), and the run claims the move from approved,
so it never runs twice. It covers every adapter's approved moves, not only Alpaca's. Its one caller
is the events cron (`/api/cron/alpaca-events`), which calls it first, and that cron does nothing at
all unless the core's switch is on and both of Alpaca's keys are set, nor while `KILL_CONNECTORS` or
any of Alpaca's three adapter ids in `CONNECTORS_KILLED` stops it; it isn't scheduled yet either. So
until the founders turn the core on nothing re-queues a stranded move, and after that only a
deployment with Alpaca's keys set and its adapters running does, for every adapter, until another
job calls it too.

**One undo window.** For money the hold is the one day `TRANSFER_DELAY_DAYS` promises, kept by the
pipeline alone: `CONNECTOR_HOLD_MINUTES.money` is that day, and the adapter is handed the day it
runs (`ActContext.today`, the person's own day, not UTC's) and adds no delay of its own. The
stand-in's transfers
(`src/lib/money-movement/transfers.ts`) keep their own delay for their own callers, which never go
through the core. Were the transfer code to keep the window instead, the release would run in its
nightly settlement, outside any grant.

## The pages

- **`/settings/connections`, "Who can act on your account"** (signed in): each AI's grant with its
  words, its limits as they really apply, its end date, when it last proposed a move and a one-tap
  Revoke; each adapter consent the same; and the moves, with the exact amount each waits for a yes
  on and who proposed it. Every move that still needs the person (waiting for a yes it can still
  be given, in its hold, running or with the partner) is listed, however many newer ones there
  are, with the newest twenty of the rest (`listActions`). It always renders, so Revoke and Cancel
  always work, and Cancel shows only where it does: before the run, or while the partner takes
  the move back. Allowing an adapter and the Yes need the core on. Its render reads only, and it's
  never kept in the browser's memory. Never offered in sign-up or onboarding (the founder's rule
  of 2026-11-19, `src/app/onboarding-no-connectors.test.ts`): opening an account or granting an AI
  happens only from the card or settings page that needs it. Nothing links to it yet, Settings
  included: until the core is on and steps 300, 302 and 307 give a person something to allow, it
  has nothing to show.
- **`/admin/connectors`** (admin): each adapter, who it's open to by the same locks (trial, sample
  and real people), its key names set or missing (never a value), how many people allowed it, its
  last move and last failure; the live AI grants by AI; and moves stuck in `running` past
  `CONNECTOR_STUCK_MINUTES`, marked done or failed by compare-and-set, with the audit row in the
  same transaction, after checking with the partner. Trial people are in none of its counts and
  in no adapter's last move or last failure (never in analytics or metrics, as on every admin
  view): once step 300's practice twin is open to them, a Try Jane visit that allows it and moves
  there isn't counted as a person who allowed it, nor as its last move or last failure
  (`status-trial.integration.test.ts`).

## The safety rails, and where each is tested

| Rail | Test |
| --- | --- |
| A real move runs only with every lock open, can't be planned while any is shut, never runs on a plan alone (even from a forged approved row) and needs that exact amount and move | `safety.integration.test.ts` 1, `who-reaches.test.ts` |
| Trial people never reach an adapter that calls a company's sandbox, at the plan, the yes, the run or a cancel at the partner, and whatever the switches say (the trial check comes first); sample data never reaches a real one | `safety.integration.test.ts` 2, `who-reaches.test.ts`, `registry.test.ts`, `gate-partners.test.ts` |
| Ten taps and ten runners give one run and one job, on `account_move` | `safety.integration.test.ts` 3, `job-kind.integration.test.ts` |
| A personalized recommendation for a real person, an AI's proposed buy included, waits for `HUMAN_REVIEW_READY`, at plan, yes and run | `safety.integration.test.ts` 4 |
| An expired, revoked, another person's or another AI's grant is refused at plan, yes and run; over a grant's limits is refused before any partner call; revoking cancels what it proposed; an AI's grant plans and never answers or runs, however a caller imports the pipeline | `grants.integration.test.ts`, `callers.test.ts` |
| A revoke is one change, one at a time for a person, and leaves other people's rows alone; a revoke or new terms landing while a plan is prepared or a run is checking stops it; plans, yeses and runners at once never pass a grant's limit or a daily cap | `permission-lock.integration.test.ts` |
| While a person's lock is held, a plan, a yes, a run, a consent, a grant and both revokes of theirs wait for it (asked of the database, not left to timing), and another person's don't; let go, a plan, a yes and a run count what landed while they waited | `lock-held.integration.test.ts` |
| Each check made a second time refuses where only it can (consent to every scope, the caps, a grant's limits, the kinds told apart); an adapter that throws fails once; a cancel never takes a running move; a yes that lost a race says what the move is now; each ending leaves its audit row | `second-checks.integration.test.ts`, `stuck-audit.integration.test.ts` |
| A consent to fewer scopes that takes the full one's place while a plan is prepared, a yes is checked or a run is checked is refused by the look under the lock, with nothing written, the move still waiting, or the adapter never called | `narrower-consent.integration.test.ts` |
| `KILL_CONNECTORS` thrown in the ops store stops a plan, a yes, a run and a consent with nothing else having read the store | `store-switch.integration.test.ts` |
| The lock covers an adapter's acting methods and every method of a partner's own client but the reads it names (named as `{ reads }`: a bare list is refused), one nobody listed, the client's own request method and ones that don't check for themselves included; no field, getter, namespace or method the language calls for itself is on the wrapper, and the client is nowhere behind it; only the pipeline opens it, around `act` and around a cancel at the partner | `registry.test.ts` (the source and the lock), `gate-partners.test.ts`, `callers.test.ts`, `grants.integration.test.ts` and `pipeline.integration.test.ts` (the grant held at run time) |
| One undo window: a cancel during the hold reaches no partner; the move runs once, for that day, the person's own | `undo-window.integration.test.ts`, `cancel-before-partner.integration.test.ts`, `src/lib/no-utc-today.test.ts` |
| The consent record only adds, keeps its kinds in code and its rows' history; taps at once leave one current row; a grant's limits fit their columns; a legal scope needs its approved text and version, and no adapter carries any yet: only the adapter's type and the code that reads it name `consentText`, however words would be attached | `consent-record.integration.test.ts`, `consent.integration.test.ts`, `grants.integration.test.ts`, `grant-limits.integration.test.ts`, `consent-words.test.ts`, `src/lib/money-constraints.integration.test.ts` |
| Download my data lists consents, grants and moves, never a token; Delete all my data removes them | `src/lib/account-deletion-grants.integration.test.ts` |
| The settings page shows each grant's words, limits, end date and last use, and every move waiting for a yes; opening it sets nothing off; its actions act for the signed-in person only, whoever the form names | `src/app/settings/connections/page-render.integration.test.ts`, `src/app/settings/connections/actions-other-person.integration.test.ts`, `list-actions.integration.test.ts`, `e2e/account-permissions.spec.ts` |
| The switches are off in code and none is read from env: with the core's constant in place, no env var turns it on, handed in or read from the process's own and whatever it is called, and `NODE_ENV` is the only one read; `registry.ts` names the process's environment only as an argument's default and decides from the constant alone; nothing else in the core names it but the admin's status view, and every caller asks `coreOn()` with nothing handed in | `registry.test.ts`, `core-switch.test.ts`, `src/gates/money-switches.test.ts` |

## What needs Cameron's words or decision

- **The core's own switch**: `PERMISSION_CORE` in `src/config/real-money.ts`, and whether
  `money-switches.mjs` lists and pins it. Until it does, CI's switch gate looks only for env
  reads of `REAL_` names, and `core-switch.test.ts` is what holds the core's switch to its
  constant.
- **The five scope labels** in `CONSENT_SCOPES` (`src/config/connectors.ts`), word for word as
  b4adeb942 had them. The four that aren't a legal scope are more than labels: under the line
  "<the adapter's name> may:" they are the consent text a person is shown and the record keeps
  (`consentWords`), from the first adapter that is registered (step 300 or 302). Nobody has
  agreed to them yet: no adapter is registered.
- **The label for the legal scope**, `ach_debit_authorization`: "Let a partner take a payment from
  your bank account, as you authorize". What a person agrees to, and what is stored, is the
  approved text; this label is what `/settings/connections` lists beside a consent that includes
  it. It describes a legal authorization in Jane's words, so it goes to counsel with the text.
- **The settings page's intro** (`src/app/settings/connections/connections.tsx`), reshaped in
  this step from b4adeb942's: "Each AI and connection you've allowed, what it may do and its
  limits. Jane asks for your yes on every move, for that exact amount. Revoke one and it stops at
  once, and anything it proposed that hasn't run is cancelled."
  **"It stops at once" says more than the code does** (the phrase is b4adeb942's own, kept): a
  revoke that lands while the adapter is already acting doesn't stop that run ("The one gap
  that's left", above). The sentence changes, or a revoke also asks the partner to take such a
  move back: his call either way. And once step 300's sweep rule moves simulated money within its
  limits, "your yes on every move" needs its exception too. The page's other new words describe
  what is there (a grant's limits, end date and last use, "Proposed by", "Waiting for your yes
  on"), and are his to read with it.
- **The words on an AI's grant screen** (step 307), and labels for any scope an AI's grant needs
  beyond today's (reading findings, proposing moves).
- **Labels for new scopes** a partner needs. Step 302's bank link rides `open_accounts` and its
  sweep enrolment `move_own_money`, and its sandbox deposit asks for no `ach_debit_authorization`
  (test bank numbers, no real debit); a real partner's ACH pull needs that scope's approved text.
- **A partner's agreements and the ACH debit authorization**, with counsel. Without approved text,
  `ach_debit_authorization` can't be granted.
- **Step 301's opt-in words**, with counsel.
- **Keeping a debit authorization after revoking** (Nacha's two-year retention): consent rows leave
  with the person today, as the Privacy page says.
- **Try Jane visits on `/admin/connectors`**: the view leaves trial people out of its counts and
  its last move and last failure, as the rule on trial people says. If a failure at step 300's
  practice twin during a Try Jane visit should show there as a signal for ops, that's an exception
  for the founders to make, as `try_stats` was.

## Not restored

The vault, the read and connect flows (`read.ts`, `connect.ts`, `link-events.ts`, the
`[connectorId]` pages), the webhook route and its signature checks, the Home-card hook
(`for-card.ts`), `connect-tap`, the cancel route, `env-check.ts` and the `connectors:check`
script, `src/lib/tax-transcripts/`, `scripts/new-connector.mjs` and
`scripts/connector-walk-person.mjs`, and every partner from Lean cut 8 but Alpaca (step 302
restored its adapter, its contract checks cut to Alpaca and the `connectors:contract` script;
Method waits for step 305).
