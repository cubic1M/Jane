# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-18T05:51Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 44 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 47 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 9.7% (of 0 merged) | 7.6% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 66.7% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 12 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 3 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 305100 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/jane-agent | 6151 | 7.8% |
| lib | 2904 | 9.1% |
| app | 1163 | 6.5% |
| lib/insurance | 441 | 4.5% |
| lib/agent | 358 | 8.7% |
| lib/import | 307 | 11.7% |
| security | 307 | 1.3% |
| lib/robinhood | 270 | 100% |
| detection | 171 | 1.2% |
| sweep | 170 | 7.6% |
| lib/money-movement | 136 | 27.9% |
| planning | 126 | 2.4% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-17T11:56Z on `d2122224`: 10 of 18 passed.

## Daily canary task

No run recorded yet.
