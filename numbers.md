# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-10T14:49Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 36 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 12 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 20% (of 0 merged) | 9.5% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 93.3% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 26 | 8 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 19 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 150411 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| detectors | 7038 | 6.6% |
| lib/jane-agent | 2769 | 2.7% |
| lib/connectors | 2708 | 100% |
| config | 1258 | 7.2% |
| lib | 800 | 3.6% |
| app | 710 | 8.2% |
| planning | 587 | 7.2% |
| lib/plaid | 422 | 5.2% |
| profile | 412 | 6.1% |
| lib/area-pages | 354 | 2.8% |
| detection | 342 | 3.8% |
| components | 201 | 15.9% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-09T19:21Z on `d2122224`: 10 of 18 passed.

## Daily canary task

No run recorded yet.
