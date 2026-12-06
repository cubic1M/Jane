# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-06T08:06Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 32 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | 4346 min | 0 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 31.4% (of 0 merged) | 10.1% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 93.3% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 20 | 8 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 22 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 150411 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/jane-agent | 2761 | 40.9% |
| lib | 2152 | 15.3% |
| app | 588 | 48.8% |
| planning | 549 | 65.4% |
| e2e | 352 | 21% |
| data-sources | 294 | 0% |
| detection | 278 | 6.8% |
| components | 267 | 79% |
| profile | 224 | 25% |
| lib/area-pages | 130 | 4.6% |
| lib/hub | 112 | 2.7% |
| config | 95 | 20% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-05T14:47Z on `d2122224`: 9 of 18 passed.

## Daily canary task

No run recorded yet.
