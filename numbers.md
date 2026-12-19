# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-19T05:41Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 45 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 10 min | 47 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 16.3% (of 0 merged) | 9.3% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 80% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 20 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 0 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 371157 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| config | 4784 | 4% |
| lib | 4250 | 7.9% |
| tax-bench | 3138 | 0% |
| planning | 2892 | 9.4% |
| app | 1996 | 18.2% |
| components | 1357 | 75.8% |
| lib/jane-agent | 1189 | 6.6% |
| lib/money-movement | 1098 | 12.1% |
| lib/connectors | 828 | 100% |
| categorize | 787 | 8.6% |
| detectors | 724 | 11.2% |
| lib/import | 705 | 1.7% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-18T11:40Z on `d2122224`: 11 of 18 passed.

## Daily canary task

No run recorded yet.
