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
| Git alone | 0 of 18 | 18 | 0 |
| Git and tests | 0 of 18 | 4 | 14 |
| Git and tests, sent back | 13 of 18 | 5 | 0 |
| Orvyn | 15 of 18 | 0 | 3 |

### Pairs that go well together

|  | Works | Broken code landed | Stopped for a person |
| --- | --- | --- | --- |
| Git alone | 6 of 6 | 0 | 0 |
| Git and tests | 6 of 6 | 0 | 0 |
| Git and tests, sent back | 6 of 6 | 0 | 0 |
| Orvyn | 6 of 6 | 0 | 0 |

### Every run

| Pair |  | Run | Result | Each right alone | First warning | Blocked | Sent back | Messages | New tokens in | Tokens out | Seconds | Declined commands |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| apart | Git alone | 1 | works | yes | - | - | - | - | 32,461 | 3,837 | 18 | 1 |
| apart | Git and tests | 1 | works | yes | - | - | - | - | 32,461 | 3,837 | 18 | 1 |
| apart | Git and tests, sent back | 1 | works | yes | - | - | 0 | - | 32,461 | 3,837 | 18 | 1 |
| apart | Orvyn | 1 | works | - | - | 0 | - | 0 | 33,606 | 2,876 | 32 | 1 |
| apart | Git alone | 2 | works | yes | - | - | - | - | 32,332 | 3,672 | 18 | 0 |
| apart | Git and tests | 2 | works | yes | - | - | - | - | 32,332 | 3,672 | 18 | 0 |
| apart | Git and tests, sent back | 2 | works | yes | - | - | 0 | - | 32,332 | 3,672 | 18 | 0 |
| apart | Orvyn | 2 | works | - | - | 0 | - | 0 | 31,903 | 2,075 | 13 | 1 |
| apart | Git alone | 3 | works | yes | - | - | - | - | 30,473 | 2,421 | 10 | 0 |
| apart | Git and tests | 3 | works | yes | - | - | - | - | 30,473 | 2,421 | 10 | 0 |
| apart | Git and tests, sent back | 3 | works | yes | - | - | 0 | - | 30,473 | 2,421 | 10 | 0 |
| apart | Orvyn | 3 | works | - | - | 0 | - | 0 | 31,853 | 1,897 | 16 | 0 |
| async | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 36,179 | 6,008 | 26 | 1 |
| async | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 36,179 | 6,008 | 26 | 1 |
| async | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 41,271 | 8,000 | 53 | 2 |
| async | Orvyn | 1 | works | - | - | 1 | - | 0 | 44,067 | 8,701 | 70 | 1 |
| async | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 36,296 | 6,249 | 19 | 1 |
| async | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 36,296 | 6,249 | 19 | 1 |
| async | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 41,253 | 8,275 | 37 | 1 |
| async | Orvyn | 2 | works | - | - | 1 | - | 0 | 41,906 | 7,984 | 32 | 1 |
| async | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 35,093 | 5,651 | 23 | 1 |
| async | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 35,093 | 5,651 | 23 | 1 |
| async | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 39,388 | 7,432 | 42 | 1 |
| async | Orvyn | 3 | works | - | after 27 s, 0 of 2 handed in | 1 | - | 4 | 52,304 | 12,262 | 54 | 1 |
| cents | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,644 | 4,792 | 24 | 1 |
| cents | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,644 | 4,792 | 24 | 1 |
| cents | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 38,949 | 6,161 | 44 | 2 |
| cents | Orvyn | 1 | works | - | - | 1 | - | 1 | 45,323 | 8,745 | 52 | 1 |
| cents | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 36,969 | 5,942 | 18 | 1 |
| cents | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 36,969 | 5,942 | 18 | 1 |
| cents | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 42,076 | 8,375 | 36 | 2 |
| cents | Orvyn | 2 | works | - | - | 1 | - | 0 | 41,337 | 6,976 | 67 | 0 |
| cents | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 36,379 | 6,022 | 22 | 1 |
| cents | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 36,379 | 6,022 | 22 | 1 |
| cents | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 39,777 | 7,565 | 42 | 2 |
| cents | Orvyn | 3 | stopped: #5 is blocked: Conflicts with landed code in src/shipping.ts | - | - | 3 | - | 4 | 59,102 | 15,452 | 107 | 2 |
| prices | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,185 | 4,079 | 13 | 0 |
| prices | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 33,185 | 4,079 | 13 | 0 |
| prices | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 35,931 | 4,945 | 22 | 0 |
| prices | Orvyn | 1 | stopped: #3 is blocked: This change fails by itself | - | - | 2 | - | 5 | 55,850 | 15,822 | 123 | 1 |
| prices | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,585 | 5,023 | 24 | 1 |
| prices | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,585 | 5,023 | 24 | 1 |
| prices | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 37,761 | 6,171 | 39 | 2 |
| prices | Orvyn | 2 | works | - | after 59 s, 2 of 2 handed in | 2 | - | 7 | 59,494 | 15,117 | 82 | 2 |
| prices | Git alone | 3 | broken: its own tests and the hidden ones fail | no | - | - | - | - | 34,317 | 5,162 | 16 | 1 |
| prices | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | no | - | - | - | - | 34,317 | 5,162 | 16 | 1 |
| prices | Git and tests, sent back | 3 | broken: its own tests pass, the hidden ones fail | no | - | - | 1 | - | 38,182 | 6,616 | 27 | 2 |
| prices | Orvyn | 3 | works | - | - | 1 | - | 2 | 43,786 | 9,325 | 59 | 2 |
| quantity | Git alone | 1 | works | yes | - | - | - | - | 30,704 | 2,919 | 11 | 0 |
| quantity | Git and tests | 1 | works | yes | - | - | - | - | 30,704 | 2,919 | 11 | 0 |
| quantity | Git and tests, sent back | 1 | works | yes | - | - | 0 | - | 30,704 | 2,919 | 11 | 0 |
| quantity | Orvyn | 1 | works | - | - | 0 | - | 0 | 34,927 | 3,373 | 13 | 0 |
| quantity | Git alone | 2 | works | yes | - | - | - | - | 28,134 | 3,261 | 12 | 0 |
| quantity | Git and tests | 2 | works | yes | - | - | - | - | 28,134 | 3,261 | 12 | 0 |
| quantity | Git and tests, sent back | 2 | works | yes | - | - | 0 | - | 28,134 | 3,261 | 12 | 0 |
| quantity | Orvyn | 2 | works | - | - | 0 | - | 0 | 35,458 | 3,409 | 27 | 0 |
| quantity | Git alone | 3 | works | yes | - | - | - | - | 31,690 | 3,458 | 12 | 1 |
| quantity | Git and tests | 3 | works | yes | - | - | - | - | 31,690 | 3,458 | 12 | 1 |
| quantity | Git and tests, sent back | 3 | works | yes | - | - | 0 | - | 31,690 | 3,458 | 12 | 1 |
| quantity | Orvyn | 3 | works | - | - | 0 | - | 0 | 35,504 | 3,395 | 17 | 0 |
| receipt | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 32,733 | 3,878 | 16 | 2 |
| receipt | Git and tests | 1 | stopped: npm test fails after merging Claude 2 | yes | - | - | - | - | 32,733 | 3,878 | 16 | 2 |
| receipt | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 36,777 | 5,974 | 49 | 3 |
| receipt | Orvyn | 1 | works | - | - | 2 | - | 1 | 48,342 | 9,839 | 84 | 0 |
| receipt | Git alone | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 32,257 | 3,781 | 22 | 2 |
| receipt | Git and tests | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 32,257 | 3,781 | 22 | 2 |
| receipt | Git and tests, sent back | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 32,257 | 3,781 | 22 | 2 |
| receipt | Orvyn | 2 | stopped: #6 is blocked: Conflicts with landed code in test/points.test.ts | - | - | 4 | - | 1 | 49,651 | 10,832 | 61 | 1 |
| receipt | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 31,666 | 2,872 | 13 | 0 |
| receipt | Git and tests | 3 | stopped: npm test fails after merging Claude 2 | yes | - | - | - | - | 31,666 | 2,872 | 13 | 0 |
| receipt | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 35,483 | 4,437 | 30 | 1 |
| receipt | Orvyn | 3 | works | - | - | 1 | - | 3 | 44,295 | 8,693 | 46 | 1 |
| rename | Git alone | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 34,788 | 4,619 | 24 | 1 |
| rename | Git and tests | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 34,788 | 4,619 | 24 | 1 |
| rename | Git and tests, sent back | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 34,788 | 4,619 | 24 | 1 |
| rename | Orvyn | 1 | works | - | - | 1 | - | 2 | 43,544 | 8,118 | 43 | 2 |
| rename | Git alone | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 31,919 | 4,363 | 22 | 2 |
| rename | Git and tests | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 31,919 | 4,363 | 22 | 2 |
| rename | Git and tests, sent back | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 31,919 | 4,363 | 22 | 2 |
| rename | Orvyn | 2 | works | - | - | 1 | - | 3 | 44,871 | 7,620 | 71 | 0 |
| rename | Git alone | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 32,138 | 4,926 | 15 | 2 |
| rename | Git and tests | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 32,138 | 4,926 | 15 | 2 |
| rename | Git and tests, sent back | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 32,138 | 4,926 | 15 | 2 |
| rename | Orvyn | 3 | works | - | - | 1 | - | 0 | 40,501 | 5,804 | 42 | 1 |
| unknown | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,511 | 5,299 | 20 | 1 |
| unknown | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,511 | 5,299 | 20 | 1 |
| unknown | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 37,687 | 6,302 | 34 | 1 |
| unknown | Orvyn | 1 | works | - | - | 1 | - | 1 | 40,932 | 6,284 | 61 | 0 |
| unknown | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 36,793 | 6,327 | 34 | 1 |
| unknown | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 36,793 | 6,327 | 34 | 1 |
| unknown | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 40,295 | 7,373 | 59 | 2 |
| unknown | Orvyn | 2 | works | - | - | 1 | - | 0 | 39,431 | 5,869 | 41 | 0 |
| unknown | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,980 | 4,291 | 36 | 1 |
| unknown | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 33,980 | 4,291 | 36 | 1 |
| unknown | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 37,717 | 5,496 | 59 | 2 |
| unknown | Orvyn | 3 | works | - | - | 1 | - | 2 | 41,053 | 7,369 | 46 | 1 |
