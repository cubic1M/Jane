# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-23T06:29Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 49 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 221 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 4.2% (of 0 merged) | 7.6% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 80% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 26 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 0 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 470961 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| traps | 4381 | 1.8% |
| lib/record | 2925 | 0.3% |
| config | 1556 | 9.6% |
| lib | 1381 | 9.1% |
| detection | 1299 | 3.9% |
| planning | 1287 | 7.8% |
| lib/prefill | 1132 | 0.4% |
| app | 1105 | 0.7% |
| detectors | 1001 | 8.9% |
| e2e | 354 | 4.2% |
| lib/plaid | 238 | 2.9% |
| lib/evidence | 85 | 3.5% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-22T13:03Z on `a57f2039`: 10 of 18 passed.

## Daily canary task

No run recorded yet.
