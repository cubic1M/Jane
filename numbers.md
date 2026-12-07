# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-07T08:53Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 33 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 0 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 7.1% (of 0 merged) | 10.1% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 93.3% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 20 | 8 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 19 |
| 9b | Closed unmerged | How much waste? | 3 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 122047 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/jane-agent | 4185 | 7.4% |
| lib | 1357 | 0.9% |
| lib/area-pages | 465 | 5.4% |
| e2e | 455 | 0.9% |
| lib/agent | 307 | 2.6% |
| app | 272 | 21% |
| components | 268 | 41% |
| detectors | 197 | 2% |
| lib/plaid | 114 | 9.6% |
| data-sources | 101 | 0% |
| insights | 66 | 0% |
| profile | 64 | 0% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-06T14:46Z on `d2122224`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
