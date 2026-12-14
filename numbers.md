# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-14T14:51Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 40 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 13 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 5.1% (of 0 merged) | 9.3% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 91.7% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 9 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 12 |
| 9b | Closed unmerged | How much waste? | 1 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 150411 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| detectors | 545 | 6.6% |
| lib/jane-agent | 521 | 7.9% |
| sweep | 439 | 5.9% |
| lib | 390 | 1% |
| app | 346 | 4.6% |
| lib/money-movement | 92 | 0% |
| lib/area-pages | 88 | 0% |
| planning | 33 | 0% |
| components | 29 | 13.8% |
| lib/insurance | 19 | 0% |
| profile | 4 | 0% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-13T20:21Z on `d2122224`: 8 of 18 passed.

## Daily canary task

No run recorded yet.
