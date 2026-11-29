# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-11-29T07:54Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 26 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 0 min | 0 min |
| 2 | Red main | Is delivery blocked? | 200 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 36 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | 0 (of 36 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 9.3% (of 36 merged) | 10.1% |
| 7 | Proof-of-fix rate | Are fixes real? | 91.7% | 93.3% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 8 | 6 |
| 9a | Merged with no founder approval | How autonomous? | 36 | 39 |
| 9b | Closed unmerged | How much waste? | 1 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 122047 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| detectors | 1068 | 14.9% |
| lib/connectors | 872 | 5.6% |
| config | 295 | 13.6% |
| lib/jane-agent | 162 | 0.6% |
| lib/voice | 139 | 0% |
| planning | 131 | 0% |
| lib | 124 | 11.3% |
| app | 22 | 0% |
| lib/area-pages | 21 | 0% |
| prisma | 9 | 22.2% |
| profile | 4 | 0% |
| root | 3 | 0% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |
| not recorded | 36 |

## Holdout scenarios

Last run 2026-11-28T14:35Z on `74e98c6f`: 8 of 18 passed.

## Daily canary task

No run recorded yet.
