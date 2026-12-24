# Benchmark results

Made by `npm run bench:report` from the files in [results](results). How it works and what it cannot show: [README.md](README.md).

## claude, haiku, default effort, 2.1.346 (Claude Code)

All tasks together. Passed counts runs; the other numbers are medians for one run.

|  | Passed | Tokens in | Not from cache | Tokens out | Seconds | Looks at code | Files opened |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Plain agent | 9 of 9 | 1,564,170 | 75,633 | 17,926 | 154 | 7 | 7 |
| With Orvyn context | 8 of 9 | 946,225 | 59,246 | 17,016 | 124 | 4 | 3 |

Orvyn's own cost, not in the seconds above: 0.8 s to read the code once, and about 3,731 tokens of context at the start, which are in the tokens above.

### By task

| Task |  | Passed | Tokens in | Not from cache | Tokens out | Seconds | Looks at code | Files opened |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lost-answer | Plain agent | 3 of 3 | 1,065,729 | 58,327 | 13,725 | 183 | 6 | 7 |
| lost-answer | With Orvyn context | 2 of 3 | 582,715 | 36,685 | 9,272 | 136 | 2 | 3 |
| remove-role | Plain agent | 3 of 3 | 1,175,332 | 60,897 | 17,926 | 137 | 4 | 4 |
| remove-role | With Orvyn context | 3 of 3 | 946,225 | 59,246 | 17,016 | 112 | 5 | 6 |
| rename-agent | Plain agent | 3 of 3 | 2,690,733 | 83,212 | 27,687 | 154 | 11 | 13 |
| rename-agent | With Orvyn context | 3 of 3 | 1,493,710 | 65,386 | 21,078 | 146 | 7 | 4 |

### Every run

| Task |  | Run | Hidden tests | Types | Old tests | Ended | Tokens in | From cache | Tokens out | Seconds | Looks | Files | Graph calls | Declined commands |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lost-answer | Plain agent | 1 | pass | pass | pass | completed | 1,065,729 | 990,096 | 12,665 | 249 | 6 | 9 | 0 | 1 |
| lost-answer | Plain agent | 2 | pass | pass | pass | completed | 1,564,170 | 1,507,024 | 14,925 | 183 | 6 | 5 | 0 | 3 |
| lost-answer | Plain agent | 3 | pass | pass | pass | completed | 923,055 | 864,728 | 13,725 | 120 | 10 | 7 | 0 | 1 |
| lost-answer | With Orvyn context | 1 | pass | pass | pass | completed | 582,715 | 546,030 | 9,272 | 136 | 1 | 1 | 0 | 1 |
| lost-answer | With Orvyn context | 2 | pass | pass | pass | completed | 805,974 | 759,527 | 11,289 | 142 | 3 | 3 | 0 | 0 |
| lost-answer | With Orvyn context | 3 | FAIL | pass | pass | completed | 325,268 | 294,852 | 4,675 | 22 | 2 | 3 | 0 | 1 |
| remove-role | Plain agent | 1 | pass | pass | pass | completed | 723,431 | 672,654 | 14,727 | 63 | 3 | 4 | 0 | 1 |
| remove-role | Plain agent | 2 | pass | pass | pass | completed | 1,175,332 | 1,114,435 | 17,926 | 137 | 4 | 1 | 0 | 4 |
| remove-role | Plain agent | 3 | pass | pass | pass | completed | 1,872,990 | 1,790,390 | 24,275 | 155 | 7 | 7 | 0 | 2 |
| remove-role | With Orvyn context | 1 | pass | pass | pass | completed | 865,150 | 788,619 | 15,542 | 110 | 5 | 6 | 1 | 0 |
| remove-role | With Orvyn context | 2 | pass | pass | pass | completed | 946,225 | 896,084 | 17,068 | 115 | 2 | 1 | 0 | 0 |
| remove-role | With Orvyn context | 3 | pass | pass | pass | completed | 1,012,872 | 953,626 | 17,016 | 112 | 5 | 6 | 0 | 1 |
| rename-agent | Plain agent | 1 | pass | pass | pass | completed | 2,690,733 | 2,597,825 | 29,663 | 164 | 19 | 20 | 0 | 4 |
| rename-agent | Plain agent | 2 | pass | pass | pass | completed | 2,702,223 | 2,619,011 | 27,687 | 154 | 11 | 13 | 0 | 7 |
| rename-agent | Plain agent | 3 | pass | pass | pass | completed | 1,848,179 | 1,769,317 | 24,718 | 134 | 10 | 8 | 0 | 5 |
| rename-agent | With Orvyn context | 1 | pass | pass | pass | completed | 1,017,577 | 955,794 | 20,264 | 153 | 7 | 4 | 1 | 1 |
| rename-agent | With Orvyn context | 2 | pass | pass | pass | completed | 1,991,675 | 1,926,289 | 21,078 | 124 | 12 | 6 | 2 | 2 |
| rename-agent | With Orvyn context | 3 | pass | pass | pass | completed | 1,493,710 | 1,415,261 | 24,533 | 146 | 4 | 3 | 0 | 4 |

## Impact prediction

On a small example whose dependencies were worked out by hand: 10 correct, 0 missed, 0 wrong. The case is in [test/impact.test.ts](../test/impact.test.ts).

## Two agents at once

Every run is in [together](together), with the code that landed and what the agents said.

**claude, haiku, low effort, 2.1.356 (Claude Code)**

### Pairs that break each other

|  | Works | Broken code landed | Stopped for a person |
| --- | --- | --- | --- |
| Git alone | 0 of 1 | 1 | 0 |
| Git and tests | 0 of 1 | 0 | 1 |
| Orvyn | 1 of 1 | 0 | 0 |

### Pairs that go well together

|  | Works | Broken code landed | Stopped for a person |
| --- | --- | --- | --- |
| Git alone | 0 of 0 | 0 | 0 |
| Git and tests | 0 of 0 | 0 | 0 |
| Orvyn | 0 of 0 | 0 | 0 |

### Every run

| Pair |  | Run | Result | Each right alone | First warning | Blocked | Messages | New tokens in | Tokens out | Seconds | Declined commands |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cents | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | 81,671 | 5,451 | 15 | 1 |
| cents | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | 81,671 | 5,451 | 15 | 1 |
| cents | Orvyn | 1 | works | - | - | 1 | 0 | 93,643 | 7,109 | 29 | 1 |
