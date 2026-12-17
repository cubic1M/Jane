# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-17T06:32Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 43 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 13 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 4.5% (of 0 merged) | 7.6% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 80% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 11 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 7 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 305100 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| detectors | 4185 | 3.4% |
| lib | 3913 | 4.5% |
| planning | 2483 | 7.1% |
| detection | 1514 | 1.5% |
| lib/area-pages | 989 | 3.6% |
| sweep | 414 | 0.2% |
| config | 196 | 5.6% |
| app | 145 | 13.8% |
| lib/investments | 116 | 10.3% |
| lib/jane-agent | 73 | 20.5% |
| insights | 60 | 25% |
| lib/import | 43 | 0% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-16T16:18Z on `d2122224`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
