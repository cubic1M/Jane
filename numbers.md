# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-08T11:13Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 34 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 0 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 7.6% (of 0 merged) | 9.3% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 93.3% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 20 | 8 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 19 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 122047 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib | 3913 | 3.8% |
| lib/jane-agent | 2510 | 8.9% |
| lib/area-pages | 1345 | 5.3% |
| app | 1167 | 11% |
| e2e | 1082 | 0% |
| sweep | 811 | 12% |
| planning | 725 | 5.9% |
| detectors | 680 | 5% |
| detection | 568 | 9.2% |
| components | 390 | 62.6% |
| lib/plaid | 333 | 0% |
| lib/insurance | 224 | 1.8% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-07T17:32Z on `d2122224`: 11 of 18 passed.

## Daily canary task

No run recorded yet.
