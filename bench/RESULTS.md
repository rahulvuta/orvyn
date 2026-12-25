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
| Git and tests, sent back | 12 of 18 | 6 | 0 |
| Orvyn | 17 of 18 | 1 | 0 |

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
| apart | Git alone | 1 | works | yes | - | - | - | - | 32,162 | 3,683 | 16 | 1 |
| apart | Git and tests | 1 | works | yes | - | - | - | - | 32,162 | 3,683 | 16 | 1 |
| apart | Git and tests, sent back | 1 | works | yes | - | - | 0 | - | 32,162 | 3,683 | 16 | 1 |
| apart | Orvyn | 1 | works | - | - | 0 | - | 0 | 32,331 | 2,040 | 23 | 0 |
| apart | Git alone | 2 | works | yes | - | - | - | - | 31,248 | 3,099 | 20 | 0 |
| apart | Git and tests | 2 | works | yes | - | - | - | - | 31,248 | 3,099 | 20 | 0 |
| apart | Git and tests, sent back | 2 | works | yes | - | - | 0 | - | 31,248 | 3,099 | 20 | 0 |
| apart | Orvyn | 2 | works | - | - | 0 | - | 0 | 32,385 | 2,252 | 71 | 0 |
| apart | Git alone | 3 | works | yes | - | - | - | - | 31,203 | 3,172 | 14 | 1 |
| apart | Git and tests | 3 | works | yes | - | - | - | - | 31,203 | 3,172 | 14 | 1 |
| apart | Git and tests, sent back | 3 | works | yes | - | - | 0 | - | 31,203 | 3,172 | 14 | 1 |
| apart | Orvyn | 3 | works | - | - | 0 | - | 0 | 33,507 | 2,821 | 88 | 0 |
| async | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 35,631 | 5,754 | 21 | 1 |
| async | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 35,631 | 5,754 | 21 | 1 |
| async | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 40,512 | 7,900 | 38 | 3 |
| async | Orvyn | 1 | works | - | - | 2 | - | 3 | 51,750 | 12,596 | 48 | 1 |
| async | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,863 | 5,615 | 21 | 1 |
| async | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 33,863 | 5,615 | 21 | 1 |
| async | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 39,846 | 7,803 | 37 | 2 |
| async | Orvyn | 2 | works | - | - | 2 | - | 1 | 49,607 | 11,492 | 35 | 2 |
| async | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 31,930 | 6,251 | 21 | 1 |
| async | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 31,930 | 6,251 | 21 | 1 |
| async | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 36,287 | 8,114 | 37 | 2 |
| async | Orvyn | 3 | works | - | - | 1 | - | 0 | 41,010 | 7,610 | 39 | 1 |
| cents | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,510 | 5,064 | 17 | 1 |
| cents | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,510 | 5,064 | 17 | 1 |
| cents | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 38,432 | 6,958 | 33 | 2 |
| cents | Orvyn | 1 | works | - | - | 1 | - | 0 | 44,111 | 8,204 | 30 | 1 |
| cents | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,183 | 5,218 | 15 | 1 |
| cents | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,183 | 5,218 | 15 | 1 |
| cents | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 38,903 | 7,592 | 29 | 2 |
| cents | Orvyn | 2 | works | - | - | 1 | - | 0 | 93,404 | 6,810 | 30 | 1 |
| cents | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,457 | 5,815 | 17 | 1 |
| cents | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,457 | 5,815 | 17 | 1 |
| cents | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 38,029 | 7,559 | 30 | 1 |
| cents | Orvyn | 3 | works | - | - | 1 | - | 3 | 48,393 | 9,173 | 41 | 0 |
| prices | Git alone | 1 | broken: its own tests and the hidden ones fail | no | - | - | - | - | 79,021 | 4,335 | 15 | 1 |
| prices | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | no | - | - | - | - | 79,021 | 4,335 | 15 | 1 |
| prices | Git and tests, sent back | 1 | broken: its own tests pass, the hidden ones fail | no | - | - | 1 | - | 82,456 | 5,623 | 25 | 3 |
| prices | Orvyn | 1 | broken: its own tests pass, the hidden ones fail | - | - | 1 | - | 1 | 86,923 | 7,525 | 35 | 2 |
| prices | Git alone | 2 | broken: its own tests and the hidden ones fail | no | - | - | - | - | 34,762 | 5,484 | 19 | 1 |
| prices | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | no | - | - | - | - | 34,762 | 5,484 | 19 | 1 |
| prices | Git and tests, sent back | 2 | broken: its own tests pass, the hidden ones fail | no | - | - | 1 | - | 37,837 | 6,646 | 29 | 2 |
| prices | Orvyn | 2 | works | - | - | 2 | - | 1 | 44,325 | 8,527 | 35 | 0 |
| prices | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,668 | 4,188 | 16 | 1 |
| prices | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 33,668 | 4,188 | 16 | 1 |
| prices | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 36,326 | 5,439 | 28 | 1 |
| prices | Orvyn | 3 | works | - | - | 1 | - | 0 | 39,417 | 5,262 | 24 | 1 |
| quantity | Git alone | 1 | works | yes | - | - | - | - | 29,286 | 3,611 | 17 | 0 |
| quantity | Git and tests | 1 | works | yes | - | - | - | - | 29,286 | 3,611 | 17 | 0 |
| quantity | Git and tests, sent back | 1 | works | yes | - | - | 0 | - | 29,286 | 3,611 | 17 | 0 |
| quantity | Orvyn | 1 | works | - | - | 0 | - | 0 | 35,321 | 3,598 | 28 | 0 |
| quantity | Git alone | 2 | works | yes | - | - | - | - | 30,974 | 2,844 | 10 | 0 |
| quantity | Git and tests | 2 | works | yes | - | - | - | - | 30,974 | 2,844 | 10 | 0 |
| quantity | Git and tests, sent back | 2 | works | yes | - | - | 0 | - | 30,974 | 2,844 | 10 | 0 |
| quantity | Orvyn | 2 | works | - | - | 0 | - | 0 | 34,343 | 3,360 | 32 | 0 |
| quantity | Git alone | 3 | works | yes | - | - | - | - | 31,218 | 2,909 | 9 | 0 |
| quantity | Git and tests | 3 | works | yes | - | - | - | - | 31,218 | 2,909 | 9 | 0 |
| quantity | Git and tests, sent back | 3 | works | yes | - | - | 0 | - | 31,218 | 2,909 | 9 | 0 |
| quantity | Orvyn | 3 | works | - | - | 0 | - | 0 | 35,932 | 3,340 | 43 | 0 |
| receipt | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,246 | 3,915 | 22 | 1 |
| receipt | Git and tests | 1 | stopped: npm test fails after merging Claude 2 | yes | - | - | - | - | 33,246 | 3,915 | 22 | 1 |
| receipt | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 36,853 | 5,578 | 35 | 1 |
| receipt | Orvyn | 1 | works | - | - | 1 | - | 0 | 38,846 | 5,690 | 53 | 1 |
| receipt | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,155 | 4,372 | 13 | 2 |
| receipt | Git and tests | 2 | stopped: npm test fails after merging Claude 2 | yes | - | - | - | - | 33,155 | 4,372 | 13 | 2 |
| receipt | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 38,393 | 6,709 | 30 | 3 |
| receipt | Orvyn | 2 | works | - | - | 1 | - | 0 | 39,201 | 5,922 | 41 | 2 |
| receipt | Git alone | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 33,243 | 5,475 | 20 | 2 |
| receipt | Git and tests | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 33,243 | 5,475 | 20 | 2 |
| receipt | Git and tests, sent back | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 33,243 | 5,475 | 20 | 2 |
| receipt | Orvyn | 3 | works | - | - | 1 | - | 3 | 44,306 | 9,104 | 51 | 0 |
| rename | Git alone | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 34,286 | 4,036 | 17 | 1 |
| rename | Git and tests | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 34,286 | 4,036 | 17 | 1 |
| rename | Git and tests, sent back | 1 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 34,286 | 4,036 | 17 | 1 |
| rename | Orvyn | 1 | works | - | - | 1 | - | 3 | 45,120 | 7,293 | 70 | 0 |
| rename | Git alone | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 33,792 | 3,684 | 15 | 0 |
| rename | Git and tests | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 33,792 | 3,684 | 15 | 0 |
| rename | Git and tests, sent back | 2 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 33,792 | 3,684 | 15 | 0 |
| rename | Orvyn | 2 | works | - | - | 1 | - | 0 | 40,037 | 5,327 | 20 | 1 |
| rename | Git alone | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 34,647 | 4,796 | 16 | 1 |
| rename | Git and tests | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | - | - | 34,647 | 4,796 | 16 | 1 |
| rename | Git and tests, sent back | 3 | broken: its own tests pass, the hidden ones fail | yes | - | - | 0 | - | 34,647 | 4,796 | 16 | 1 |
| rename | Orvyn | 3 | works | - | - | 1 | - | 0 | 40,863 | 5,982 | 42 | 1 |
| unknown | Git alone | 1 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,711 | 4,837 | 18 | 1 |
| unknown | Git and tests | 1 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 33,711 | 4,837 | 18 | 1 |
| unknown | Git and tests, sent back | 1 | works | yes | - | - | 1 | - | 37,417 | 6,125 | 29 | 1 |
| unknown | Orvyn | 1 | works | - | - | 1 | - | 0 | 40,071 | 6,274 | 42 | 1 |
| unknown | Git alone | 2 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 34,088 | 4,679 | 16 | 1 |
| unknown | Git and tests | 2 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 34,088 | 4,679 | 16 | 1 |
| unknown | Git and tests, sent back | 2 | works | yes | - | - | 1 | - | 37,550 | 5,669 | 30 | 2 |
| unknown | Orvyn | 2 | works | - | - | 1 | - | 0 | 40,204 | 6,589 | 25 | 2 |
| unknown | Git alone | 3 | broken: its own tests and the hidden ones fail | yes | - | - | - | - | 33,884 | 4,653 | 17 | 1 |
| unknown | Git and tests | 3 | stopped: npm test fails after merging Claude 1 | yes | - | - | - | - | 33,884 | 4,653 | 17 | 1 |
| unknown | Git and tests, sent back | 3 | works | yes | - | - | 1 | - | 37,652 | 5,923 | 29 | 2 |
| unknown | Orvyn | 3 | works | - | - | 1 | - | 0 | 38,578 | 5,597 | 19 | 1 |
