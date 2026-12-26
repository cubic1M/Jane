# Flake list

**The nightly phone run failed on 2026-12-26: https://github.com/cubic1M/Jane/actions/runs/51959959276. CI on main doesn't run the phone project, so nothing else will catch this. The debugger owns it.**

Updated 2026-12-26T14:35Z after each CI run, for the runs since 2026-12-12. A first-try failure is one a Playwright retry or a job re-run may have hidden.

- Main runs clean on the first try: 0 of 5 (0%)
- Main, last 3 days: no runs
- PR runs clean on the first try: 20 of 47 (43%)
- Nightly phone runs clean on the first try: 0 of 15 (0%)
- First-try failures a retry or re-run hid: 50

## Tests

| Test | Last 3 days | Passed later | Failed every try | On main | Last |
| --- | --- | --- | --- | --- | --- |
| [mobile] e2e/card-links-stay-phone.spec.ts › on a phone, following a card's page keeps the card, and Yes still works | 4 | 0 | 15 | 15 | [2026-12-26](https://github.com/cubic1M/Jane/actions/runs/51959959276) |
| [mobile] e2e/tax-set-aside.spec.ts › it comes up unasked: the card has the figure and how sure Jane is | 4 | 0 | 15 | 15 | [2026-12-26](https://github.com/cubic1M/Jane/actions/runs/51959959276) |
| [mobile] e2e/plan.spec.ts › the plan opens with three, the rest behind more, and a Yes is instant with Revert | 2 | 3 | 0 | 3 | [2026-12-24](https://github.com/cubic1M/Jane/actions/runs/51609385296) |
| [mobile] e2e/transactions-more.spec.ts › Transactions can be read all the way back, 100 at a time | 1 | 2 | 0 | 2 | [2026-12-26](https://github.com/cubic1M/Jane/actions/runs/51959959276) |
| [chromium] e2e/chat.spec.ts › the demo bank lands in Jane's chat, and Yes answers a finding @critical | 0 | 16 | 0 | 0 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50477649940) |
| [chromium] e2e/demo-bank.spec.ts › a demo bank fills the report with fake data, labelled as fake, and can be removed @critical | 0 | 8 | 1 | 2 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50477649940) |
| [mobile] e2e/messy-bank.spec.ts › a messy bank's exports: nothing counted twice, no false subscriptions, no transfer bills | 0 | 0 | 7 | 7 | [2026-12-18](https://github.com/cubic1M/Jane/actions/runs/50310927793) |
| [chromium] e2e/insurance-chosen-stays.spec.ts › the chosen insurance stays on the quotes page after it reloads | 0 | 2 | 0 | 2 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50446335816) |
| [chromium] e2e/debts.spec.ts › refinance offers compare total cost and pick one, labelled | 0 | 2 | 0 | 2 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50446335816) |
| src/lib/jane-agent/checks/real-path.integration.test.ts › the path people are really answered on when Claude doesn't answer at first, on the demo bank refused_always | 0 | 2 | 0 | 1 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50459267638) |
| src/lib/jane-agent/checks/real-path.integration.test.ts › the path people are really answered on when Claude doesn't answer at first, on the demo bank blocked_always | 0 | 2 | 0 | 1 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50459267638) |
| src/lib/jane-agent/checks/real-path.integration.test.ts › the path people are really answered on when Claude doesn't answer at first, on the demo bank empty_always | 0 | 2 | 0 | 1 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50459267638) |
| [mobile] e2e/instant-pages.spec.ts › what a person has seen › after a Yes, no page shows the old numbers; before it, the page comes from memory | 0 | 1 | 0 | 1 | [2026-12-22](https://github.com/cubic1M/Jane/actions/runs/51090978910) |
| [chromium] e2e/home-fixes.spec.ts › an opened card keeps the next ones open, until one is shut | 0 | 1 | 0 | 1 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50472038760) |
| [chromium] e2e/landing.spec.ts › the column pans from capital to base as the page scrolls | 0 | 1 | 0 | 1 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50464828657) |
| [chromium] e2e/chat-options.spec.ts › cheaper car insurance comes as comparison cards, and a pick starts the switch | 0 | 1 | 0 | 1 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50446335816) |
| [mobile] e2e/insurance.spec.ts › a policy document is read for the person to check and confirm (step 151) | 0 | 1 | 0 | 1 | [2026-12-16](https://github.com/cubic1M/Jane/actions/runs/49706210665) |
| [mobile] e2e/landing.spec.ts › the column pans from capital to base as the page scrolls | 0 | 1 | 0 | 1 | [2026-12-12](https://github.com/cubic1M/Jane/actions/runs/49038827540) |
| src/lib/jane-agent/figure-ledger.integration.test.ts › the figure ledger on real tool results passes Jane's rule replies, which come from the same numbers | 0 | 1 | 0 | 0 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50465740809) |
| [mobile] e2e/phone-home-arrive-top.spec.ts › Home opened from an upload starts at the top, on time and on a slow phone | 0 | 1 | 0 | 0 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50451273708) |
| src/lib/prefill/answer.integration.test.ts › answering a blank on a fill sheet counts answers per person in the database and refuses past the limit | 0 | 1 | 0 | 0 | [2026-12-19](https://github.com/cubic1M/Jane/actions/runs/50433041525) |
| [chromium] e2e/hubs.spec.ts › the hubs gather every page, with live numbers from the demo bank @critical | 0 | 1 | 0 | 0 | [2026-12-12](https://github.com/cubic1M/Jane/actions/runs/49034155529) |
| src/sweep/same-twice.integration.test.ts › one person made twice from the same data shows each the same thing in the same order | 0 | 1 | 0 | 0 | [2026-12-12](https://github.com/cubic1M/Jane/actions/runs/49020653050) |

## Jobs that failed on the first try

| Job | Main | PRs |
| --- | --- | --- |
| Phone (3/3) | 15 | 0 |
| Phone (1/3) | 15 | 0 |
| Unit tests (2/4) | 1 | 7 |
| Phone (2/3) | 7 | 0 |
| Unit tests (4/4) | 0 | 6 |
| Unit tests (1/4) | 0 | 4 |
| Migration safety | 0 | 3 |
| End-to-end tests (1/3) | 2 | 0 |
| Lint, format and typecheck | 0 | 1 |
| End-to-end build | 0 | 1 |
| Unit tests (3/4) | 0 | 1 |
