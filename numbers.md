# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-24T06:39Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 50 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 305 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 5.3% (of 0 merged) | 7.6% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 91.7% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 30 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 0 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 1531580 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/prefill | 4727 | 2.5% |
| lib/jane-agent | 2281 | 11.6% |
| planning | 1234 | 2.4% |
| traps | 833 | 5.9% |
| detectors | 822 | 4.1% |
| app | 789 | 8.4% |
| components | 720 | 1.7% |
| lib | 540 | 10% |
| config | 272 | 4% |
| e2e | 194 | 0.5% |
| detection | 64 | 28.1% |
| lib/membership | 31 | 25.8% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-23T12:43Z on `a57f2039`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
