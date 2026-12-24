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
| Git alone | 0 of 6 | 6 | 0 |
| Git and tests | 0 of 6 | 1 | 5 |
| Git and tests, sent back | 5 of 6 | 1 | 0 |
| Orvyn | 4 of 6 | 1 | 1 |

### Pairs that go well together

|  | Works | Broken code landed | Stopped for a person |
| --- | --- | --- | --- |
| Git alone | 2 of 2 | 0 | 0 |
| Git and tests | 2 of 2 | 0 | 0 |
| Git and tests, sent back | 2 of 2 | 0 | 0 |
| Orvyn | 2 of 2 | 0 | 0 |

### Every run

| Pair |  | Run | Result | Each right alone | First warning | Blocked | Sent back | Messages | New tokens in | Tokens out | Seconds | Declined commands |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| apart | Git alone | 1 | works | yes | - | - | - | - | 32,358 | 3,635 | 14 | 0 |
| apart | Git and tests | 1 | works | yes | - | - | - | - | 32,358 | 3,635 | 14 | 0 |
| apart | Git and tests, sent back | 1 | works | yes | - | - | 0 | - | 32,358 | 3,635 | 14 | 0 |
| apart | Orvyn | 1 | works | - | - | 0 | - | 0 | 33,709 | 3,069 | 15 | 1 |
| async | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,665 | 6,501 | 17 | 2 |
| async | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,665 | 6,501 | 17 | 2 |
| async | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 39,180 | 8,101 | 28 | 3 |
| async | Orvyn | 1 | stopped: Claude 1 handed in nothing | - | - | 0 | - | 0 | 36,498 | 4,740 | 15 | 1 |
| cents | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 74,704 | 4,863 | 16 | 1 |
| cents | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 74,704 | 4,863 | 16 | 1 |
| cents | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 77,661 | 6,034 | 26 | 2 |
| cents | Orvyn | 1 | works | - | - | 1 | - | 0 | 86,261 | 6,939 | 27 | 1 |
| prices | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 57,380 | 5,312 | 18 | 1 |
| prices | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 57,380 | 5,312 | 18 | 1 |
| prices | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 60,668 | 6,787 | 28 | 2 |
| prices | Orvyn | 1 | works | - | - | 0 | - | 1 | 38,583 | 5,391 | 23 | 2 |
| quantity | Git alone | 1 | works | yes | - | - | - | - | 29,831 | 2,748 | 8 | 0 |
| quantity | Git and tests | 1 | works | yes | - | - | - | - | 29,831 | 2,748 | 8 | 0 |
| quantity | Git and tests, sent back | 1 | works | yes | - | - | 0 | - | 29,831 | 2,748 | 8 | 0 |
| quantity | Orvyn | 1 | works | - | - | 0 | - | 0 | 34,727 | 3,267 | 12 | 0 |
| receipt | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 31,860 | 3,600 | 12 | 1 |
| receipt | Git and tests | 1 | stopped: npm test fails after merging Claude 2 | yes | - | - | - | - | 31,860 | 3,600 | 12 | 1 |
| receipt | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 38,332 | 6,268 | 28 | 3 |
| receipt | Orvyn | 1 | broken: its own tests pass, the hidden ones fail | - | - | 0 | - | 0 | 35,083 | 3,225 | 13 | 0 |
| rename | Git alone | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 39,792 | 4,663 | 13 | 1 |
| rename | Git and tests | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 39,792 | 4,663 | 13 | 1 |
| rename | Git and tests, sent back | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 39,792 | 4,663 | 13 | 1 |
| rename | Orvyn | 1 | works | - | - | 0 | - | 1 | 39,400 | 5,371 | 22 | 1 |
| unknown | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,908 | 5,281 | 14 | 2 |
| unknown | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,908 | 5,281 | 14 | 2 |
| unknown | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 38,534 | 6,414 | 24 | 3 |
| unknown | Orvyn | 1 | works | - | - | 0 | - | 0 | 63,208 | 5,766 | 19 | 1 |
