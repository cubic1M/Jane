# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-01T16:35Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 28 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 13 min | 0 min |
| 2 | Red main | Is delivery blocked? | 15 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 7 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | 0 (of 7 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 5.7% (of 7 merged) | 10.1% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 95.5% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 8 | 6 |
| 9a | Merged with no founder approval | How autonomous? | 7 | 36 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 122047 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/area-pages | 116 | 3.4% |
| detectors | 111 | 8.1% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |
| not recorded | 7 |

## Holdout scenarios

Last run 2026-11-30T17:28Z on `c7603a8c`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
