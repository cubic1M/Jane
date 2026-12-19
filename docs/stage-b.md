# Stage B: the partner swap

Stage A (Phase AW, steps 288–297) ran automated investing on practice money: a paper ledger, the
sample market, demo advice only, `REAL_ACCOUNT_ADVICE = false`. Lean cuts 3, 4 and 5 (#2461,
#2469) removed its practice portfolio: the paper broker, the autopilot's plan, the daily scan, the
questionnaire and the market-history cron are gone. Stage B puts a licensed broker-dealer or RIA
partner behind the seams that are on main (section 2). Alpaca is the first partner and Atomic the
fallback (Phase AX). Nothing is signed, so everything here runs in Alpaca's sandbox or on simulated
money, and none of it reaches a real person without the founders and counsel.

## 1. Decisions that come first (founder and counsel)

- **The partner, and who is the adviser of record.** Jane recommends and the partner executes
  (a broker-dealer), or the partner is the RIA and Jane is its interface. That choice decides
  the disclosures (Form CRS, Form ADV Part 2), the suitability records and who signs off on the
  model portfolios.
- **`REAL_ACCOUNT_ADVICE`** (`src/config/advice.ts`) is revisited with counsel. Until it
  changes, real accounts get facts only, and every Stage A path stays behind `adviceMode`.
- **CLAUDE.md's "no money movement, no investing" rule** changes in the same PR as the swap,
  with the founder's sign-off. Stage A never moves money.
- **Every number marked FOR REVIEW** is signed off before it touches real money:
  - `MODEL_PORTFOLIOS` and `TARGET_MIXES`;
  - `AUTOPILOT_LIMITS`;
  - `SCAN_CAPS`, `DIP_MIN_DROP`, `HARVEST_MIN_LOSS_SHARE`, `OPPORTUNITY_MAX_SHARE` and the
    news patterns (`src/config/practice-scan.ts`);
  - `SCAN_CONFIDENCE`;
  - `HARVEST_PARTNERS` (whether ITOT, IXUS and AGG are "not substantially identical" for the
    wash-sale rule is a question for the tax adviser).

The list above is the record of what was decided first. Lean cuts 3, 4 and 5 removed most of the
constants it names along with the practice portfolio; of them only `TARGET_MIXES`
(`src/config/investing.ts`) is still in the code. Whatever comes back with the swap is signed off
as the list says.

**Opening accounts (founders, 2026-12-18).** Beside the Stage A rule (section 3): Jane opens
accounts in Alpaca's sandbox for test identities only, with invented names, a new `@example.com`
address each time, a Social Security number in an area SSA never issues and invented bank numbers,
never a real person's data (step 302). Opening a real person's account is the founders' and
counsel's call (step 304). Until then the Stage A rule stands for every real person.

## 2. The seams on main

- **Orders: `BrokeragePartner`** (`src/lib/brokerage/partner.ts`). `brokeragePartner()` returns
  `simulatedBrokerage`, which fills every order on paper at the demo price and records it in
  `brokerage_orders`. `refuseCrypto` refuses a whole batch with any crypto in it, whichever
  partner is in use. A `Confirmation` is `filled`, `rejected` or `pending`: a real partner accepts
  an order and fills it later, so its confirmation stays `pending` until its events say how it
  went.
- **Money: `MoneyMovementPartner`** (`src/lib/money-movement/partner.ts`, step 144).
  `moneyPartnerFor` returns the stand-in, which records each transfer and moves nothing, for a
  person whose data is only the demo bank, and nothing for anyone else. A partner with `release`
  keeps each transfer in Jane's own queue until its day, so an undo before then never reaches it.
- **The grant lock** (step 309, `docs/connectors.md`). A partner's own client is wrapped by
  `gatedPartner` (`src/lib/connectors/gate.ts`): each of its acting methods works only inside the
  grant the pipeline opens around a registered adapter's act, never for a trial person, and only
  the reads it names answer without one. The core's own switch, `PERMISSION_CORE`, is declared
  nowhere, so the core is off everywhere.
- **Alpaca's sandbox adapter** (step 302, `src/lib/connectors/alpaca/`). Three adapters behind
  the lock: `alpaca_sandbox` opens a test account and links its bank, `alpaca_sandbox_funding`
  moves money in and out by ACH and enrolls the account in Alpaca's FDIC Bank Sweep, and
  `alpaca_sandbox_orders` places buys by dollar amount. The sweep reads Alpaca's tiers when it
  runs, inside the grant, and enrolls with an explicit tier; with none, the enrollment stays
  simulated and nothing more is sent. Alpaca's sandbox hosts are the only hosts (the Broker API's,
  and the auth host's for a token); no production host is in the code. None is registered: tests
  and a founder's sandbox run hand them in.
  `brokeragePartner()` still returns `simulatedBrokerage`, and `moneyPartnerFor` never returns
  Alpaca's rail, so no page reaches Alpaca.

What the swap still needs here:

- `brokeragePartner()` and `moneyPartnerFor` pick the partner from config, never per request,
  once the founders and counsel say so, in the same PR as the CLAUDE.md change.
- Orders are notional (dollars). Alpaca takes dollar amounts from $1, as market orders for the
  day, in assets it marks fractionable; anything else needs whole shares.
- Timing: a day order placed after the close waits for the next session. Holidays, halts,
  partial fills and rejected orders each need a reason in the record, and never retry silently.
- Hard limits stay in Jane's code, checked before every order, even if the partner checks too.

## 3. Accounts, keys and records

- Account opening and KYC happen at the partner, in the partner's flow. Jane never creates an
  account (Stage A rule). Jane stores the partner's account id per user, encrypted with
  AES-256-GCM under `TOKEN_ENCRYPTION_KEY`, as Plaid tokens are, and never logs or returns it.
- The sandbox exception (section 1): step 302 opens sandbox accounts for test identities only.
  It keeps Alpaca's ids (the account, its number, the bank relationship, each transfer it sent)
  and their statuses, and the sweep enrollment's status, in the vault (`connector_credentials`),
  encrypted as above, and never a key, a tax id or a date of birth. A move's own reference is a
  digest of Alpaca's id (of Jane's key, for an enrollment left simulated), or Jane's own id for a
  buy, never Alpaca's id.
- One new env var, with no secret in it. Alpaca's broker sandbox credentials go in
  `ALPACA_BROKER_KEY_ID` and `ALPACA_BROKER_SECRET_KEY`, already in `.env.example`, and
  `ALPACA_BROKER_AUTH` says how they are sent: empty for client credentials, traded for a token,
  or `legacy` for keys sent as HTTP Basic auth (`docs/connectors.md`). The hosts are always the
  sandbox's, with no setting to change them. Alpaca's event streams are authenticated
  reads, not signed webhooks, so there is no webhook secret: a cron reads them from a stored
  cursor (`/api/cron/alpaca-events`), after queueing any approved move whose job was never queued
  (`src/lib/connectors/requeue.ts`). It does nothing unless the core's switch is on, both keys
  are set and `ALPACA_BROKER_AUTH` is empty or `legacy`, nothing while `KILL_CONNECTORS` or any
  of the three adapters' ids in `CONNECTORS_KILLED` stops it, and it isn't in `vercel.json`'s
  schedule until the founders turn the core on. The queueing covers every adapter's approved
  moves, not only Alpaca's: until another job does it too, a deployment without Alpaca's keys, or
  with one of its ids stopped, queues no stranded move of any adapter (`docs/connectors.md`).
- A suitability record (the person's answers and the level they gave, with the date and the
  version of `TARGET_MIXES`) is built with the swap: Stage A's questionnaire went with the
  practice portfolio.
- `audit_log`: real orders, fills, cancels and pauses get their own events, added to
  `src/lib/team-access.ts`. The sandbox adapter's moves use the pipeline's events
  (`connector_action_*`) and the vault's (`connector_credential_stored`).

## 4. Market data

- Set `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY` and `ALPACA_DATA_FEED` (`.env.example`):
  `marketData()` switches to Alpaca by itself (`src/lib/market/alpaca.ts`). These are the
  market-data keys, not the broker's.
- The sample market stays for tests and the Try Jane people. It must never price a real order:
  a real partner's prices come from its fills, not from `marketData()`.

## 5. Taxes and lots

- With real money, lots and cost basis come from the partner, and the 1099-B is the record.
  `lotsFor` (`src/planning/investment-taxes.ts`) builds lots from a holding's transactions today.
- The wash-sale check must look at **every account the person has**: Plaid investment
  transactions, the 401(k), IRAs and dividend reinvestment. `washReplacements` in the same file
  already takes buys from any account.
- A harvest only runs in a taxable account, so whatever suggests one has to know the account
  type.

## 6. What the person sees

- The label changes from "Demo advice: sample data, not financial advice" to the partner's
  required disclosure. Cards and chat answers keep a percentage, a reason and the caps.
- Approving a real trade or a real transfer is its own explicit yes on that move: the
  pipeline's (step 309), with its hold as the one undo window.
- Every FDIC, insurance, sweep or rate sentence waits for Cameron and counsel, from Alpaca's own
  terms. No rate and no coverage figure is in the code, Jane never calls itself a bank, and
  Alpaca's sweep is always "Alpaca's FDIC Bank Sweep".
- Pausing must stop orders not yet sent, and say plainly what was already placed.

## 7. Tests

What step 302 has:

- `src/test-setup/no-alpaca.ts`: any request from a test to an Alpaca host fails and is counted,
  as the Anthropic guard does (`src/test-setup/no-anthropic.ts`).
- Contract tests on fixtures in `src/lib/connectors/alpaca/__fixtures__/`, shaped from Alpaca's
  documented examples (each file names its page and date), run in CI without the network. A
  founder's run of `npm run connectors:contract` against the sandbox prints field names and yes
  or no, never values, refuses under CI, and with `CONNECTOR_RECORD=1` writes cleaned responses in
  their place.
- Every refusal (crypto, a deposit sent as an order, a move over a cap, a missing grant, a trial
  person) happens before any call to Alpaca, and with the core's switch off every person still
  gets the simulated seams.

What the swap adds:

- A test that no code path places a real order or moves real money without the locks in
  `src/config/real-money.ts`, and that the simulated seams stay the default.
- A test that a real order breaking the hard limits is never sent.
- A test of the wash-sale check across a real account and every other account.
