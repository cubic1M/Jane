# Is autonomy holding?

Written by `scripts/ops/numbers.mjs` at 2026-12-16T11:55Z. No model is involved.

**Baselining until 2026-12-01. There are no thresholds yet:** nobody publishes these numbers for unattended agents, so any target today would be invented. 42 of 28 days recorded.

| # | Number | Answers | Last day | 28-day median |
| --- | --- | --- | --- | --- |
| 1 | Deploy lag | Is the pipeline alive? | no data | 13 min |
| 2 | Red main | Is delivery blocked? | 0 min | 0 min |
| 3 | Rolled back or reverted | Did releases hold? | 0 (of 0 merged) | 0 |
| 4 | Bad deploy to last-good | How fast is recovery? | no data | no data |
| 5 | Escaped bugs per 100 PRs | Is the gate leaking? | no data (of 0 merged) | 0 |
| 6 | Lines changed again in 21 days | Does the work last? | 10.1% (of 0 merged) | 9.3% |
| 7 | Proof-of-fix rate | Are fixes real? | no data | 80% |
| 8 | Tasks silent for 2 hours | Is anything stuck? | 38 | 11 |
| 9a | Merged with no founder approval | How autonomous? | 0 | 7 |
| 9b | Closed unmerged | How much waste? | 0 | 0 |
| 10 | Tokens per merged PR | Is it affordable? | no data | 238484 |
| 11 | Planted bugs caught | Is review worth it? | no data | no data |

Number 5 counts only bugs someone or something finds, so it will read low at first. Number 6 is one day's commits from 21 days ago. Number 7 counts unmarked fixes by their words, so it can only overstate. Number 10 counts only PRs that carry an `Agent:` line.

## Number 6 by area

| Area | Lines added | Changed again |
| --- | --- | --- |
| lib/jane-agent | 3799 | 3.1% |
| planning | 2578 | 6.9% |
| lib/daily-report | 1951 | 0.2% |
| lib | 1049 | 16.3% |
| app | 619 | 17.6% |
| lib/connectors | 578 | 100% |
| detectors | 362 | 0.3% |
| profile | 305 | 1.3% |
| insights | 278 | 8.6% |
| e2e | 198 | 6.6% |
| lib/area-pages | 128 | 10.9% |
| components | 109 | 1.8% |

## Who did the work

| Model / Claude Code | Merged PRs |
| --- | --- |

## Holdout scenarios

Last run 2026-12-16T01:38Z on `d2122224`: 10 of 18 passed.

## Daily canary task

No run recorded yet.
