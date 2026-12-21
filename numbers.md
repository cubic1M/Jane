# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-21T06:14Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 47 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 2637 min | 74 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 2.1% (of 0 merged) | 7.6% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 80% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 20 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 0 |
| 9b | Closed unmerged | How much waste? | 2 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 382641 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| planning | 2493 | 1.8% |
| lib | 1541 | 0.5% |
| components | 515 | 7.8% |
| tax-bench | 476 | 0.4% |
| detectors | 424 | 1.2% |
| lib/plaid | 296 | 1.4% |
| lib/hub | 163 | 0% |
| e2e | 154 | 3.9% |
| profile | 123 | 3.3% |
| app | 91 | 0% |
| config | 51 | 11.8% |
| prisma | 50 | 18% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-20T11:09Z on `a57f2039`: 11 of 18 passed.

## Daily canary task

No run recorded yet.
