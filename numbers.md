# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-04T01:26Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 30 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 1067 min | 0 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 3 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | 0 (of 3 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 6.5% (of 3 merged) | 9.3% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 95.5% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 9 | 8 |
| 9a | Merged with no founder approval | How autonomous? | 3 | 32 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 150411 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib | 2203 | 10.3% |
| lib/jane-agent | 1636 | 8.6% |
| app | 1565 | 9.6% |
| lib/offers | 1245 | 1.8% |
| lib/invariants | 1051 | 0.7% |
| lib/live | 935 | 2% |
| data-sources | 638 | 0.2% |
| lib/plaid | 592 | 5.6% |
| config | 483 | 1.2% |
| e2e | 456 | 7.9% |
| planning | 190 | 3.7% |
| detection | 174 | 8% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |
| not recorded | 3 |

## Holdout scenarios

Last run 2026-12-03T05:38Z on `b3e60fa2`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
