# Legal drafts for the closed beta

`/terms` (`src/app/terms/page.tsx`) and `/privacy` (`src/app/privacy/page.tsx`) are drafts in
plain language, written from what the app does today. Both pages carry a "Draft for the closed
beta, to be reviewed by a lawyer" notice until `LEGAL_REVIEWED=true` is set
(`src/config/legal.ts`). Changing either page in a way people should agree to again means
bumping `TERMS_VERSION`, which asks every user to accept once on their next visit.

## What the drafts say, and where it comes from in the code

Rewritten 2026-10-26 from the code as it is today. Updated 2026-12-04 for the sign-up page
(`/join`) and the removal of the practice and paper accounts (`TERMS_VERSION` 2026-12-04, so
everyone accepts once more). `src/app/legal-pages.test.tsx` checks each claim below against the code it names, so
a change in one breaks the test until the pages say it too.

| Claim | Source |
| --- | --- |
| Sign-up needs an invite (closed beta), unless made on the sign-up page "when it's offered"; Try Jane only "when it's offered" | `BETA_INVITE_ONLY` (`src/lib/launch-check.ts`), `src/lib/auth-gate.ts`; `joinPageOn()` and `JOIN_PAGE.production = false` (`src/config/join.ts`), `holdJoinPlace` (`src/lib/invites.ts`); `trialEnabled()` in `src/lib/trial.ts` (production only with `TRY_JANE=1`) |
| The sign-up page's mobile number: stored on the texts consent only; changed on that page; replaced records kept with their number; kept until the account is deleted; in Download my data; not sent to anyone | `src/lib/join/consent.ts`, `src/app/join/done.tsx`, `JoinConsent` in `prisma/schema.prisma` (`onDelete: Cascade`), `src/lib/data-export-rest.ts`; `src/lib/join/leaves-with-account.integration.test.ts` |
| The two permissions, quoted; words, version, time, IP address and browser recorded; no button withdraws one (write to us, or delete the account) | `JOIN_BOXES`, `JOIN_CONSENT_VERSION` (`src/config/join.ts`), `src/lib/join/consent.ts`, `src/app/api/join/consent/route.ts` |
| Jane sends no text messages yet; the conditions texts will come with | No code reads a stored number but the sign-up page's own (`src/lib/join/consent.ts`), and no texting library is installed; the conditions are `JOIN_BOXES.texts` and these pages |
| The permission to contact companies isn't used for real accounts yet; when it is, only after a yes to that exact action | `CONCIERGE_ACTIONS.realAccounts = false` (`src/config/concierge.ts`), `JOIN_BOXES.contact` |
| Google sign-in: it tells Jane the email, that it's verified, name, picture address and account id; tokens are not kept | `src/lib/auth-adapter.ts` (`createUser`, `linkAccount`), `AuthAccount` in `prisma/schema.prisma`, `src/lib/auth-gate.ts` (`email_verified`) |
| Market prices, when switched on, come from Alpaca, asked by ticker and date | `src/lib/market/index.ts`, `src/lib/market/alpaca.ts` |
| Bank access is read-only through Plaid; Jane never moves money | Plaid Transactions, with Liabilities and Investments optional (`src/lib/plaid/link.ts`); no Auth, Transfer or Payment Initiation product |
| Real accounts: you make changes yourself; Jane and the team don't contact companies | `CONCIERGE_ACTIONS.realAccounts = false` (`src/config/concierge.ts`), `src/lib/concierge-mode.ts` |
| When `ROBINHOOD_LINK=1`: Robinhood is read-only by Jane's own list of tools; account numbers thrown away; tokens encrypted; deleted on disconnect, inactivity and account deletion | `src/lib/robinhood/mcp-client.ts`, `src/lib/robinhood/parse.ts`, `src/lib/robinhood/secrets.ts`, `src/lib/robinhood/connection.ts`, `docs/setup/robinhood.md` |
| Plaid tokens and uploaded documents encrypted with AES-256-GCM | `TOKEN_ENCRYPTION_KEY`, `src/lib/crypto.ts`; `src/lib/documents/store.ts` |
| CSV uploads parsed in memory, never stored as a file | `src/app/import/` |
| What Anthropic receives (chat, card text, check-in, weekly review, uploaded documents, merchant names) and never (passwords, bank sign-in, Plaid connection, account numbers, raw descriptions) | `src/lib/jane-agent/claude.ts`, `src/lib/ask/tools.ts`, `src/lib/explain.ts`, `src/lib/check-in.ts`, `src/lib/strategist.ts`, `src/lib/documents/extract.ts`, `src/lib/tax-notices/read.ts`, `src/lib/prior-return/read.ts`, `src/lib/draft-return/read.ts`, `src/lib/subscription-check.ts` |
| No financial advice for real accounts; demo advice on sample data, labelled | `REAL_ACCOUNT_ADVICE = false` (`src/config/advice.ts`), `src/lib/advice-mode.ts`, `src/lib/guardrails.ts` |
| Retention periods | `src/config/retention.ts` (the privacy page reads it directly) |
| Banks disconnected after 60 days unused, with an email 7 days before | `INACTIVE_ITEM_DAYS`, `REMOVAL_WARNING_DAYS` (`src/config/retention.ts`) |
| Delete everything in one step; Plaid first, nothing deleted if Plaid can't be reached; ids-only audit record; /goodbye | `deleteAllData` (`src/lib/account-deletion.ts`), `src/app/goodbye/page.tsx` |
| Trials deleted after `TRIAL_HOURS`, never emailed or counted | `src/lib/trial.ts`, `src/config/trial.ts`, `src/lib/analytics.ts` (`isTrialUser`) |
| Trying Jane with your own statement: a new temporary person per start, deleted on Start over, sign-out or a new start, else within `TRIAL_DELETED_WITHIN_HOURS` (72); only a start and delete record stays; no Anthropic for the upload; real-account rules; offered in production only with `TRY_STATEMENT=1`. **Not reviewed by a lawyer yet** | `src/lib/statement-trial.ts`, `src/lib/trial-delete.ts`, `src/config/statement-trial.ts`, `src/app/try/statement-actions.ts` |
| PostHog gets event names and some figures, keyed by a random id, from the server, only when configured | `src/lib/analytics.ts` (`POSTHOG_KEY`) |
| Beta activity log: pages, buttons, which fields were filled and their length, never typed values; real beta users only (not admins, trials, the demo bank); 180 days; disclosed on /signup | `src/lib/activity/`, `src/config/activity.ts` (`ACTIVITY_DISCLOSURE`), `src/app/api/activity/route.ts` |
| Resend sends sign-in links and the emails people opt into | `src/lib/email.ts` |
| Browser push carries notifications when turned on | `src/lib/push.ts` (`VAPID_*`) |
| Cookies: the sign-in cookie; `fc_invite` and `fc_terms` (15 minutes); the sign-up page's `fc_join` (15 minutes) and `fc_join_sent` (the typed address, 1 hour); `fc_aid` (a random id, a year); browser storage for display choices | Auth.js; `src/lib/auth-actions.ts`; `src/lib/join/ticket.ts`, `src/lib/join/sent.ts`; `src/app/api/events/route.ts`; `src/components/side-chat/store.ts`, `src/lib/ask-jane.ts`, `src/app/landing-mode-switch.tsx` |
| Contact address | `contactEmail()` (`src/config/legal.ts`): `SUPPORT_EMAIL`, else the first `ADMIN_EMAILS` address, else a "[contact email to be added]" placeholder |

## Claims a lawyer must check

1. **The operator.** "Jane, run by Financial Controller" (`COMPANY_NAME`): the legal entity, its
   address, governing law and venue are missing.
2. **Contact.** Until `SUPPORT_EMAIL` is set the pages show a founder's admin address, or a
   placeholder. Is an email enough, or is a postal address or privacy contact required?
3. **"Jane never moves money" and "read-only".** True of the Plaid products asked for; confirm
   the wording against Plaid's own terms and its production checklist disclosures.
4. **"Jane and our team don't contact companies for you" (real accounts), and the
   authorisation wording.** True while `CONCIERGE_ACTIONS.realAccounts` is false; the demo and
   trial flow still has a simulated agent. "Acting for you" in the Terms and the permission ticked
   on the sign-up page (`JOIN_BOXES.contact`) are drafts: is that enough authority to contact a
   company for someone (agency or power of attorney, limits, how it is shown to the company), and
   is a yes to each action, as promised, enough?
5. **"No financial advice for your real accounts" / "general information".** Is that enough for a
   service that explains people's own money with AI? Do the labelled demo recommendations on
   sample data raise investment-adviser questions?
6. **Practice and paper accounts (removed).** The practice portfolio, the paper account and
   their strategy replays were removed from the app (lean cut, 2026-11-30), and from the Terms and
   Privacy pages on 2026-12-04. Their old tables are still in the database (they were offered only
   with sample data).
7. **Anthropic.** The list of what Claude receives, and the absolute "never receives …". Should
   the policy describe Anthropic's API retention and no-training terms, and is consent needed
   beyond accepting the policy?
8. **"We don't sell your data" and "not for advertising".** Check against CCPA/CPRA's definitions
   of sale and sharing, including PostHog analytics.
9. **Cookies.** The list (sign-in, two 15-minute sign-up cookies, the sign-up page's two, a
   year-long random visit id)
   and "no advertising cookies or tracking pixels". Does the visit id need a notice or consent in
   any state we serve?
10. **Retention.** Account data is kept until the person deletes it; banks are disconnected after
    60 days unused; analytics records 395 days; error reports 90 days; the audit log keeps ids-only
    deletion records indefinitely. Are these acceptable, and is "until you delete it" allowed for
    inactive accounts?
11. **Deletion.** "Deletes your account and everything in it" except the ids-only security record.
    Does that meet deletion-request rules (timing, confirmation, backups)?
12. **Trials.** "Deleted after 24 hours" (`TRIAL_HOURS`) and "never emailed, never counted".
13. **Partners and the membership test.** The referral-fee disclosure and "we'll tell you before
    any recurring charge"; insurance referral fees stay off until counsel answers
    (`COUNSEL_INSURANCE_REFERRALS`).
14. **Age, eligibility, invite sharing, suspension, "as is" and the liability limit.** Enforceable
    as written? Is an arbitration clause or class-action waiver advisable?
15. **GLBA and state privacy laws.** Does reading bank data through Plaid make us a financial
    institution needing a GLBA notice? Which state laws apply to an invite-only beta?

16. **Text-message consent and carrier rules.** Is `JOIN_BOXES.texts`, with the conditions on
    both pages, enough consent for automated texts (TCPA and state law)? What do US carriers
    require before the first text (10DLC or toll-free registration, the opt-in as shown,
    frequency, STOP and HELP handling, the no-sharing sentence)? One box covers account texts and
    "things I ask it to do"; the page also records the Terms with the same two ticks.
17. **Keeping phone numbers.** The number, and every earlier one a person replaced, is kept with
    the consent record until the account is deleted. Nothing checks that a number is the
    person's own. There is no button to withdraw a consent. Is that acceptable, how long must or
    may consent records be kept, and does deletion on request conflict with keeping proof of
    consent?

## Open questions for the lawyer

1. **Who is the operator?** The pages say "Jane, run by Financial Controller" (`COMPANY_NAME`).
   What is the legal entity, its address, and the governing law and venue for disputes?
2. **Contact email.** `contactEmail()` uses `SUPPORT_EMAIL`, else the sender in `EMAIL_FROM`.
   Is a support inbox enough, or do we need a postal address or a privacy contact?
3. **Not financial advice.** Is the "general information, not advice" wording enough for a
   service that explains people's own money with AI? Do the sample-data "demo advice"
   recommendations, even labelled, raise investment-adviser questions?
4. **Concierge actions.** When someone approves, Jane or our team contacts a company for them
   (for example to cancel a subscription). Do we need a written authorisation or agency wording,
   and limits on what we may say for them?
5. **AI processing.** Anthropic receives financial data to write answers. What should the
   policy say about Anthropic's retention and its no-training commitment for API data, and do we
   need consent beyond agreeing to the policy?
6. **Gramm-Leach-Bliley and state privacy laws.** Does reading bank data through Plaid make us a
   financial institution for GLBA's privacy notice? Which state laws (CCPA/CPRA and others) apply
   to a closed beta of 10–30 people, and what rights wording do they need?
7. **Plaid's requirements.** Plaid's end-user privacy policy and its production checklist ask
   for specific disclosures. Do the drafts cover them before we apply for Plaid Production?
8. **Retention.** Account data is kept until the person deletes it. Is that acceptable, or
   should inactive accounts be deleted after a set time (banks are already disconnected after 60
   days of inactivity)? How long should the audit log keep its ids-only deletion records?
9. **Waitlist.** We store waitlist emails and send nothing. What notice does that need at the
   point of collection, and how long may we keep them?
10. **Liability and warranty.** Is the "as is" beta wording and the liability limit enforceable
    as written, and is an arbitration clause or class-action waiver advisable?
11. **Age and eligibility.** The terms say 18 or older and accounts the person may share. Is that
    enough, and what about household members' joint accounts?
12. **Referral fees and the membership test.** What disclosure do partner fees and the Stripe
    membership test need?
13. **Beta activity log.** During the beta we record each signed-in person's pages, button
    presses, which form fields they filled (and the length, never the value) and time on page, in
    our own database, with a one-line notice on /signup and in the policy. Is that notice enough
    under California's wiretap and session-replay case law (CIPA), or do we need an opt-in box?

## When the review is done

Set `LEGAL_REVIEWED=true`, bump `TERMS_VERSION` if the wording changed, and update this file
with what was decided.
