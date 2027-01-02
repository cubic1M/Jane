# Flake list

**The nightly phone run failed on 2027-01-02: https://github.com/cubic1M/Jane/actions/runs/53311939786. CI on main doesn't run the phone project, so nothing else will catch this. The debugger owns it.**

Updated 2027-01-02T15:07Z after each CI run, for the runs since 2026-12-19. A first-try failure is one a Playwright retry or a job re-run may have hidden.

- Main runs clean on the first try: no runs
- Main, last 3 days: no runs
- PR runs clean on the first try: 2 of 5 (40%)
- Nightly phone runs clean on the first try: 0 of 14 (0%)
- First-try failures a retry or re-run hid: 12

## Tests

| Test | Last 3 days | Passed later | Failed every try | On main | Last |
| --- | --- | --- | --- | --- | --- |
| [mobile] e2e/card-links-stay-phone.spec.ts › on a phone, following a card's page keeps the card, and Yes still works | 4 | 0 | 14 | 14 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/tax-set-aside.spec.ts › it comes up unasked: the card has the figure and how sure Jane is | 4 | 0 | 14 | 14 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/record-facts.spec.ts › lists each fact with where it came from, and Forget removes one for good | 2 | 0 | 2 | 2 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/tax-set-aside.spec.ts › the calculation is shown, says no advice, and takes a correction | 2 | 0 | 2 | 2 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/tax-set-aside.spec.ts › demo advice says set aside, with its label | 2 | 0 | 2 | 2 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/taxes.spec.ts › the tax plan: moves by deadline, and one on the deadlines with a tap | 2 | 0 | 2 | 2 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/transactions-more.spec.ts › Transactions can be read all the way back, 100 at a time | 1 | 2 | 0 | 2 | [2026-12-31](https://github.com/cubic1M/Jane/actions/runs/52990688893) |
| [mobile] e2e/voice.spec.ts › speak a question with the keyboard, send it, and hear the answer | 1 | 1 | 0 | 1 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/demo-bank.spec.ts › a demo bank fills the report with fake data, labelled as fake, and can be removed @critical | 1 | 1 | 0 | 1 | [2027-01-02](https://github.com/cubic1M/Jane/actions/runs/53311939786) |
| [mobile] e2e/hubs.spec.ts › the hubs gather every page, with live numbers from the demo bank @critical | 1 | 1 | 0 | 1 | [2026-12-30](https://github.com/cubic1M/Jane/actions/runs/52779171088) |
| [mobile] e2e/plan.spec.ts › the plan opens with three, the rest behind more, and a Yes is instant with Revert | 0 | 3 | 0 | 3 | [2026-12-24](https://github.com/cubic1M/Jane/actions/runs/51609385296) |
| [mobile] e2e/hidden-figures.spec.ts › every big figure starts hidden, shows on its own, and is hidden again on the next visit | 0 | 1 | 0 | 1 | [2026-12-28](https://github.com/cubic1M/Jane/actions/runs/52352584364) |
| [chromium] e2e/chat.spec.ts › the demo bank lands in Jane's chat, and Yes answers a finding @critical | 0 | 2 | 0 | 0 | [2026-12-27](https://github.com/cubic1M/Jane/actions/runs/52039673997) |
| [mobile] e2e/instant-pages.spec.ts › what a person has seen › after a Yes, no page shows the old numbers; before it, the page comes from memory | 0 | 1 | 0 | 1 | [2026-12-22](https://github.com/cubic1M/Jane/actions/runs/51090978910) |

## Jobs that failed on the first try

| Job | Main | PRs |
| --- | --- | --- |
| Phone (1/3) | 14 | 0 |
| Phone (3/3) | 14 | 0 |
| Dependency audit | 0 | 3 |
