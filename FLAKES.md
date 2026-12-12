# Flake list

**The nightly phone run failed on 2026-12-12: https://github.com/cubic1M/Jane/actions/runs/48907152566. CI on main doesn't run the phone project, so nothing else will catch this. The debugger owns it.**

Updated 2026-12-12T00:52Z after each CI run, for the runs since 2026-11-28. A first-try failure is one a Playwright retry or a job re-run may have hidden.

- Main runs clean on the first try: 11 of 87 (13%)
- Main, last 3 days: no runs
- PR runs clean on the first try: 123 of 266 (46%)
- Nightly phone runs clean on the first try: 0 of 13 (0%)
- First-try failures a retry or re-run hid: 320

## Tests

| Test | Last 3 days | Passed later | Failed every try | On main | Last |
| --- | --- | --- | --- | --- | --- |
| [chromium] e2e/chat.spec.ts › the demo bank lands in Jane's chat, and Yes answers a finding @critical | 6 | 100 | 0 | 0 | [2026-12-10](https://github.com/cubic1M/Jane/actions/runs/48637440221) |
| [mobile] e2e/card-links-stay-phone.spec.ts › on a phone, following a card's page keeps the card, and Yes still works | 3 | 0 | 13 | 13 | [2026-12-12](https://github.com/cubic1M/Jane/actions/runs/48907152566) |
| [mobile] e2e/tax-set-aside.spec.ts › it comes up unasked: the card has the figure and how sure Jane is | 3 | 0 | 12 | 12 | [2026-12-12](https://github.com/cubic1M/Jane/actions/runs/48907152566) |
| [mobile] e2e/messy-bank.spec.ts › a messy bank's exports: nothing counted twice, no false subscriptions, no transfer bills | 3 | 0 | 7 | 7 | [2026-12-12](https://github.com/cubic1M/Jane/actions/runs/48907152566) |
| [chromium] e2e/demo-bank.spec.ts › a demo bank fills the report with fake data, labelled as fake, and can be removed @critical | 2 | 53 | 3 | 5 | [2026-12-10](https://github.com/cubic1M/Jane/actions/runs/48628395181) |
| src/sweep/same-twice.integration.test.ts › one person made twice from the same data shows each the same thing in the same order | 1 | 2 | 1 | 1 | [2026-12-10](https://github.com/cubic1M/Jane/actions/runs/48628395181) |
| [mobile] e2e/phone-import-chip.spec.ts › after an upload the notice covers nothing on a phone, and a finding's link out is a tap | 1 | 1 | 0 | 0 | [2026-12-10](https://github.com/cubic1M/Jane/actions/runs/48628395181) |
| [chromium] e2e/debts.spec.ts › refinance offers compare total cost and pick one, labelled | 0 | 31 | 0 | 31 | [2026-12-03](https://github.com/cubic1M/Jane/actions/runs/47001912009) |
| [chromium] e2e/try.spec.ts › five tries in a row each reach the chat in 8 seconds and a card in 25 | 0 | 17 | 9 | 26 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46583491763) |
| [chromium] e2e/first-scan-card.spec.ts › the first scan's yes/no card shows as the scan ends, without a reload | 0 | 20 | 0 | 19 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46844036891) |
| [chromium] e2e/insurance-chosen-stays.spec.ts › the chosen insurance stays on the quotes page after it reloads | 0 | 19 | 0 | 12 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46842924890) |
| [chromium] e2e/hubs.spec.ts › the hubs gather every page, with live numbers from the demo bank @critical | 0 | 10 | 0 | 6 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46965716786) |
| [mobile] e2e/transactions-more.spec.ts › Transactions can be read all the way back, 100 at a time | 0 | 4 | 0 | 4 | [2026-12-05](https://github.com/cubic1M/Jane/actions/runs/47542090139) |
| [chromium] e2e/instant-pages.spec.ts › one person's pages never show to another › another tab signing out empties this one too | 0 | 5 | 0 | 3 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46667456416) |
| [chromium] e2e/instant-pages.spec.ts › one person's pages never show to another › deleting the account empties the memory | 0 | 4 | 0 | 3 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46673612624) |
| [chromium] e2e/instant-pages.spec.ts › one person's pages never show to another › signing out empties the memory, and Back shows nothing of theirs | 0 | 5 | 0 | 2 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46667456416) |
| [chromium] e2e/insurance.spec.ts › a policy document is read for the person to check and confirm (step 151) | 0 | 4 | 0 | 3 | [2026-11-30](https://github.com/cubic1M/Jane/actions/runs/46344745240) |
| [chromium] e2e/transactions-more.spec.ts › Transactions can be read all the way back, 100 at a time | 0 | 3 | 0 | 3 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46850551486) |
| [chromium] e2e/instant-pages.spec.ts › what a person has seen › a Yes in another tab reaches this one | 0 | 4 | 0 | 2 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46708168433) |
| [chromium] e2e/instant-pages.spec.ts › what a person has seen › after a Yes, no page shows the old numbers; before it, the page comes from memory | 0 | 4 | 0 | 2 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46133656865) |
| [mobile] e2e/phone-tree-tabs.spec.ts › an area page's tree and tabs fit a phone from the start | 0 | 2 | 0 | 2 | [2026-12-07](https://github.com/cubic1M/Jane/actions/runs/47916405851) |
| [chromium] e2e/instant-pages.spec.ts › what a person has seen › hidden figures start hidden on every return, from memory or by Back | 0 | 2 | 1 | 2 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46168608068) |
| [chromium] e2e/net-worth-chart.spec.ts › the axis fits what is on screen: ranges, zoom buttons, keys and the wheel all refit it, and there are no break marks | 0 | 0 | 4 | 4 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46117763462) |
| [chromium] e2e/try.spec.ts › 'Try it with sample data' opens Jane's chat with a sample person @critical | 0 | 3 | 0 | 0 | [2026-12-05](https://github.com/cubic1M/Jane/actions/runs/47494630609) |
| [chromium] e2e/chat-lookup.spec.ts › a purchase from before is found whatever the bank called it, and the answer says when | 0 | 0 | 3 | 3 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46909473973) |
| src/lib/live/watches.integration.test.ts › reverse matching leaves a person another run is scanning, and does not undo what an overlapping run recorded | 0 | 2 | 1 | 1 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46835259952) |
| [chromium] e2e/instant-pages.spec.ts › coming back to a page › refreshes quietly when the page is old | 0 | 2 | 0 | 1 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46680743734) |
| [chromium] e2e/decisions.spec.ts › a real account › a no can be undone and puts the card back | 0 | 0 | 3 | 3 | [2026-11-29](https://github.com/cubic1M/Jane/actions/runs/46219090762) |
| [chromium] e2e/chat-options.spec.ts › cheaper car insurance comes as comparison cards, and a pick starts the switch | 0 | 2 | 0 | 1 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46146621182) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people renter | 0 | 0 | 3 | 3 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people family | 0 | 0 | 3 | 3 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people freelancer | 0 | 0 | 3 | 3 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people equity | 0 | 0 | 3 | 3 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people preretire | 0 | 0 | 3 | 3 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people retiree | 0 | 0 | 3 | 3 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| [mobile] e2e/debts.spec.ts › refinance offers compare total cost and pick one, labelled | 0 | 1 | 0 | 1 | [2026-12-06](https://github.com/cubic1M/Jane/actions/runs/47673157491) |
| [mobile] e2e/instant-pages.spec.ts › one person's pages never show to another › signing out empties the memory, and Back shows nothing of theirs | 0 | 1 | 0 | 1 | [2026-12-05](https://github.com/cubic1M/Jane/actions/runs/47542090139) |
| [mobile] e2e/instant-pages.spec.ts › one person's pages never show to another › someone else signing in, in another tab, empties this one | 0 | 1 | 0 | 1 | [2026-12-05](https://github.com/cubic1M/Jane/actions/runs/47542090139) |
| [mobile] e2e/activity.spec.ts › typing in a field records no value (admin) | 0 | 1 | 0 | 1 | [2026-12-05](https://github.com/cubic1M/Jane/actions/runs/47542090139) |
| [chromium] e2e/instant-pages.spec.ts › the first scan's page starts no preloads | 0 | 1 | 0 | 1 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46879003838) |
| src/detection/money.property.test.ts › every finding, for anyone's rows has dollars that recompute from its own transactions | 0 | 1 | 1 | 1 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46728638932) |
| [chromium] e2e/home-fixes.spec.ts › Home: hide the checklist at once, trees start at their branches, no greeting | 0 | 1 | 0 | 1 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46664758121) |
| [chromium] e2e/tap.spec.ts › every kind of tap shows its change within 150 ms | 0 | 1 | 0 | 1 | [2026-12-01](https://github.com/cubic1M/Jane/actions/runs/46624813483) |
| [chromium] e2e/voice.spec.ts › speak a question with the keyboard, send it, and hear the answer | 0 | 1 | 0 | 1 | [2026-11-29](https://github.com/cubic1M/Jane/actions/runs/46313101844) |
| [chromium] e2e/net-worth-chart.spec.ts › the net worth chart scrubs, changes range and returns to today | 0 | 1 | 0 | 1 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46203759514) |
| [chromium] e2e/instant-pages.spec.ts › one person's pages never show to another › someone else signing in, in another tab, empties this one | 0 | 1 | 0 | 1 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46135365908) |
| src/lib/consolidation-qa.integration.test.ts › the merges, on the eight sample people owner | 0 | 0 | 2 | 2 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46111268857) |
| [chromium] e2e/landing.spec.ts › the column pans from capital to base as the page scrolls | 0 | 1 | 0 | 1 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46106911218) |
| src/lib/jane-agent/figure-ledger.integration.test.ts › the figure ledger on real tool results passes Jane's rule replies, which come from the same numbers | 0 | 1 | 1 | 0 | [2026-12-05](https://github.com/cubic1M/Jane/actions/runs/47498125853) |
| src/lib/invariants/nightly.integration.test.ts › the nightly invariants recomputes a fee finding from the rows it lists, and those from what's stored | 0 | 0 | 1 | 1 | [2026-12-02](https://github.com/cubic1M/Jane/actions/runs/46909473973) |
| src/lib/sentry.test.ts › reportToSentry delivers an event a real server can read, holding nothing about a person | 0 | 1 | 0 | 0 | [2026-11-30](https://github.com/cubic1M/Jane/actions/runs/46342927716) |
| [mobile] e2e/try.spec.ts › five tries in a row each reach the chat in 8 seconds and a card in 25 | 0 | 0 | 1 | 1 | [2026-11-29](https://github.com/cubic1M/Jane/actions/runs/46283690329) |
| src/lib/one-number-cushion.integration.test.ts › a month of spending, one number preretire: one month of spending | 0 | 1 | 0 | 0 | [2026-11-29](https://github.com/cubic1M/Jane/actions/runs/46212574239) |
| src/lib/jane-agent/retirement-guess.integration.test.ts › the retirement planner without an investor profile answers the couple near retirement from their accounts, saying the age is a guess | 0 | 1 | 0 | 0 | [2026-11-29](https://github.com/cubic1M/Jane/actions/runs/46212456693) |
| src/lib/live/arrivals.integration.test.ts › new findings told the moment they're found finds what a bank's webhook set off, through the real sync, and times it | 0 | 1 | 0 | 0 | [2026-11-29](https://github.com/cubic1M/Jane/actions/runs/46212075451) |
| src/tax-bench/properties.test.ts › the estimate, for any person owes no less before refundable credits as wages rise (nothing else changing) | 0 | 1 | 0 | 0 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46170808848) |
| src/config/tax-params/shim-readers.test.ts › readers of the frozen 2026 shims in tax-rates.ts are exactly the known list, which only gets shorter | 0 | 0 | 1 | 1 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46135421990) |
| src/lib/jane-agent/checks/real-path.integration.test.ts › the path people are really answered on when Claude doesn't answer at first, on the demo bank refused_always | 0 | 1 | 0 | 0 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46133656865) |
| src/lib/jane-agent/checks/real-path.integration.test.ts › the path people are really answered on when Claude doesn't answer at first, on the demo bank blocked_always | 0 | 1 | 0 | 0 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46133656865) |
| src/lib/jane-agent/checks/real-path.integration.test.ts › the path people are really answered on when Claude doesn't answer at first, on the demo bank empty_always | 0 | 1 | 0 | 0 | [2026-11-28](https://github.com/cubic1M/Jane/actions/runs/46133656865) |

## Jobs that failed on the first try

| Job | Main | PRs |
| --- | --- | --- |
| Unit tests (2/4) | 4 | 21 |
| End-to-end tests (3/3) | 23 | 0 |
| Unit tests (4/4) | 1 | 20 |
| Unit tests (1/4) | 3 | 13 |
| Unit tests (3/4) | 1 | 13 |
| Phone (1/3) | 13 | 0 |
| Phone (3/3) | 13 | 0 |
| End-to-end tests (1/1) | 0 | 12 |
| End-to-end tests (1/3) | 10 | 0 |
| Dependency audit | 2 | 5 |
| Phone (2/3) | 7 | 0 |
| End-to-end tests (2/3) | 4 | 0 |
| Lint, format and typecheck | 0 | 3 |
| Access proof | 0 | 2 |
| Gates | 0 | 1 |
| Migration safety | 0 | 1 |
| Test scope | 0 | 1 |
| Secret scan | 1 | 0 |
