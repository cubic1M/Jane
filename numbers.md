# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-20T05:35Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 46 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 1158 min | 57 min |
| 2 | Red main | Is delivery blocked? | 61 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 5 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | 0 (of 5 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 8.8% (of 5 merged) | 8.8% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 22.2% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 20 |
| 9a | Merged with no founder approval | How autonomous? | 5 | 0 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | 6400760 | 382641 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/plaid | 7381 | 1.7% |
| lib/tax-facts | 3455 | 0.4% |
| lib | 2698 | 1.3% |
| lib/jane-agent | 1869 | 3.2% |
| components | 1782 | 58.2% |
| planning | 1465 | 0.8% |
| tax-bench | 1381 | 9.4% |
| e2e | 1263 | 30.3% |
| app | 1176 | 16.1% |
| config | 901 | 10.4% |
| detectors | 710 | 2.8% |
| lib/ask | 313 | 3.5% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |
| unknown / 2.1.353 | 4 |
| unknown / 2.1.352 | 1 |

## Holdout scenarios

Last run 2026-12-19T11:05Z on `a57f2039`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
