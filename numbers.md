# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-13T13:49Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 39 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 13 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 2.5% (of 0 merged) | 9.5% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 93.3% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 8 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 15 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 150411 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| sweep | 821 | 3.9% |
| lib/jane-agent | 761 | 0.7% |
| planning | 392 | 1.3% |
| lib | 274 | 0% |
| lib/hub | 254 | 0% |
| lib/plaid | 189 | 1.6% |
| profile | 142 | 14.1% |
| detection | 79 | 8.9% |
| config | 13 | 0% |
| detectors | 7 | 0% |
| app | 3 | 33.3% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-12T21:05Z on `d2122224`: 8 of 18 passed.

## Daily canary task

No run recorded yet.
