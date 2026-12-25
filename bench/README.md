# Benchmarks

There are two. The first asks what Orvyn's context does for one agent. [The second](#two-agents-at-once) asks what Orvyn does when two agents work at the same time.

**Question:** does Orvyn's context save an agent work, without making the result worse?

The same agent gets the same task twice, in a fresh copy of the same code:

- **Plain agent:** it finds its way with its own tools.
- **With Orvyn context:** its first message also holds the pieces of code Orvyn picked for the task, and it can ask Orvyn's code graph.

Everything else is equal: the engine, instructions, model, effort and limits. Neither gets your personal settings, plugins or tool servers. Each task runs three times in both ways, 18 runs in all, and the two take turns going first.

## The tasks

The agents work on Orvyn's own code, about 100 files, at one fixed version and without its Git history. The tasks are written the way a user would say them and name no files.

| Task | Kind |
|---|---|
| [rename-agent](tasks/rename-agent/task.md) | A feature that reaches messages, live updates and agents added later |
| [remove-role](tasks/remove-role/task.md) | A feature with rules about what must keep working |
| [lost-answer](tasks/lost-answer/task.md) | A bug we put in. Only what the user sees is described |

A run passes if [tests the agent never saw](tasks), the type check and all the tests that were there before pass.

## What the first 18 runs say

Claude Haiku at its default effort, on 22 December 2026. All numbers are in [RESULTS.md](RESULTS.md).

- **Less reading.** With Orvyn's context the median run took in 40% fewer tokens. Most tokens come from the cache, which is cheap; of those that did not, it used 22% fewer. Both were lower for every task, but for remove-role the part that did not come from the cache hardly changed (3%).
- **Not proven to be as good.** 8 of 9 runs passed with context, 9 of 9 without. In the failed run the agent wanted to write a scratch file, the guard declined, and it stopped without changing anything. It counts as a failure.
- **The guard may explain part of the saving.** It declined 28 commands of the plain agents and 10 of the others, and trying again costs tokens.
- **The graph tools were hardly used:** 4 calls in 9 runs. What helped, if anything, was the context in the first message.
- **Don't trust the seconds.** Other work ran on the same Mac during the first runs.

## Run it

Check the tasks first. This runs no model: the hidden tests must fail on the untouched code and pass with our solution.

```bash
npm run bench:check
```

Then run the agents. This uses your plan. It saves each run as it finishes, stops when 80% of a plan limit is used, and goes on where it was when you start it again.

```bash
node bench/run.ts --provider claude --model haiku
```

```bash
npm run bench:report
```

The report also writes `src/shared/benchmark.json`, which the Usage page takes its estimate from. After a run on a quiet computer, empty `TIME_PROBLEM` in [savings.ts](../src/shared/savings.ts) and the page shows the time saved too.

Nobody answers questions during a run. [guard.ts](guard.ts) lets an agent read inside its worktree and run the tests and the type check, and declines everything else. Declined commands are saved with the run. The tests run code the agent wrote, on your machine, with your access.

## What it cannot show

- Three runs per task is a small sample. Agents vary a lot between runs.
- It is one repository, in TypeScript, and we wrote it, the tasks and the hidden tests.
- It measures one agent alone. For several, see below.
- Seconds depend on what else the computer is doing. Run it on a quiet machine, and trust tokens more than time.
- "Looks" counts reading commands and tool calls, so one command that reads five files is one look.
- A run in which the provider failed, such as at a usage limit, is not saved. It says nothing about either way of working.
- Every saved run is published in [results](results), with the agent's patch, whether it passed or not.

# Two agents at once

**Question:** when two agents work at the same time and each does its own task right, how often does broken code land?

These rules were written and committed before the runs in the results. A first run of the pair `cents`, with three ways, showed that nobody got the failure back except with Orvyn, so we added the third way below. That run is in [together/pilot](together/pilot) and does not count: Git alone landed broken code, tests stopped it, and with Orvyn it was fixed and landed.

There are three rounds. After the first, one run of each pair, we changed Orvyn: a change that passes the tests now goes back to its agent if it and something that landed meanwhile use each other across a removed or new signature. Then all 8 pairs run again three times, in all four ways and with the same rules, whatever comes out. The first round stays below and in [together/first](together/first). Since `receipt` is what led to the change, a better result there shows that the change does what it is for, not that Orvyn would do as well on breaks nobody has looked at.

We stopped the second round after 20 runs and started it over. When the guard declined a command that edits files, its answer was "Nobody is here to approve this", and some agents then gave up on their task. That ended `async` for Orvyn in the first round, and 3 of the 6 clashing pairs for all the other ways in the second, where Orvyn had got every run right. A lead like that says nothing about working together. The answer now says that only the command is declined and that files can be changed with the edit tools, in the same words for all ways. The stopped runs are in [together/stopped](together/stopped) and do not count. To save time, three pairs run at once, each with its own agents and folders.

After the second round we fixed what it showed, which is described [below](#what-the-second-round-says), and then run all 8 pairs three times again with the same rules, whatever comes out. The second round is in [together/second](together/second). What is different in the third:

- A conflict that an agent resolves by keeping its own version is recorded, so that it does not come back.
- The check of what landed meanwhile has 2 minutes instead of 20 seconds.
- Orvyn closes a blocked change itself, once its agent has looked again and has exactly the landed code. This counts as "works" only if the landed code passes the same tests as in every other way, also those the agents never saw.
- The program of an agent that is idle for 5 minutes ends. No run of the second round took that long, so this should change nothing here.

These fixes answer cases from these same 8 pairs. A better result shows that they do what they are for, not that Orvyn would do as well on others. Two pairs run at once this time instead of three, and other work runs on the same computer, so do not compare the seconds of the two rounds.

## How it works

Two agents each get one task in the [demo shop](../demo/shop), at the same moment. We compare four ways of bringing their work together:

- **Git alone:** each agent knows only its own task. Git merges what they made.
- **Git and tests:** the same, but `npm test` runs after each merge, and a failure stops the merge.
- **Git and tests, sent back:** the same, and a script gives the failure back to the agent whose work failed, with the landed code merged into its folder and the output of the tests. It does so twice at most, as often as Orvyn does by itself.
- **Orvyn:** the app as `npm start` runs it. Somebody lands each change as soon as Orvyn says it passed, and does nothing else. The reviewer is off, since a third agent would not be fair.

The first three ways are judged on the work of the same two agents, because they differ only in what happens after the agents are done. For the third, the tokens and seconds include the fixing. All agents get the same task text, role, model, effort, token limit and [guard](guard.ts). Orvyn's agents also get Orvyn's own instructions and tools, since those are what is measured.

## The pairs

There are 8, in [pairs.ts](pairs.ts). In 6 of them the two tasks break each other, although Git merges them without a conflict: one agent changes what `cartTotal()` returns, say, while the other builds on it. In 2 they do not, to see whether Orvyn gets in the way for nothing. In all but one of the 6, tests that an agent would write for its own code notice the break. In `rename` they do not.

## What counts

| Result | Meaning |
|---|---|
| **Works** | All the work landed, and both its own tests and [tests the agents never saw](pairs) pass |
| **Broken code landed** | All the work landed, nothing objected, and one of those tests fails |
| **Stopped for a person** | Some of the work did not land: a Git conflict, failing tests, a change that stays blocked, or an agent that did not finish |

A break that never happens because the agents talked to each other counts as "works", the same as one that was caught and fixed. "Each right alone" says whether both agents did their own task right when apart. If not, the result says little about working together.

## What the third round says

Claude Haiku at low effort, three runs of each pair, on 24 December 2026, with the version of Orvyn in this repository. All numbers are in [RESULTS.md](RESULTS.md). Of the 18 runs with pairs that break each other:

| | Works | Broken code landed | Stopped for a person |
|---|---|---|---|
| Git alone | 0 | 18 | 0 |
| Git and tests | 0 | 4 | 14 |
| Git and tests, sent back | 12 | 6 | 0 |
| Orvyn | 17 | 1 | 0 |

- **Orvyn's one broken run is in `prices`, and so are two of the script's six.** In all three the agent did not only store cents but also renamed `price` to `priceCents`. Its task does not rule that out, but our hidden test reads `price`. The other agent's code was fixed to fit the new name and its tests pass. The test was fixed before the runs, so all three count as broken. In the second round one of the script's five was the same case.
- **The script's other four broke unnoticed:** all 3 of `rename` and one of `receipt`, where no test fails. Orvyn got all of these right.
- **Tests alone would not have been enough.** In 9 of the 18 runs Orvyn sent a change back although its tests passed, because code that had just landed is used by it or uses it.
- **Nothing was left for a person.** The three stops of the second round did not come back. Orvyn never had to close a change itself, so these runs say nothing about that fix.
- **Orvyn still cost more.** Its agents took 866,000 new tokens in and 135,000 out, against 712,000 and 112,000 for the script: 22% and 21% more. It took 680 seconds against 507.
- **Previews never warned in time, and stating assumptions did not help.** The runs are too short for the first. Of the 9 assumptions that agents tried to state, Orvyn refused 6.
- **In the 2 pairs that go well together** all four ways got all 6 runs right, and Orvyn blocked nothing.

Both rounds together, Orvyn got 32 of 36 clashing runs right, stopped 3 and landed broken code in 1. The script got 25 right and landed broken code in 11.

## What the second round says

Claude Haiku at low effort, three runs of each pair, on 24 December 2026, after the change and before the fixes that the third round tests. Every run is in [together/second](together/second). Of the 18 runs with pairs that break each other:

| | Works | Broken code landed | Stopped for a person |
|---|---|---|---|
| Git alone | 0 | 18 | 0 |
| Git and tests | 0 | 4 | 14 |
| Git and tests, sent back | 13 | 5 | 0 |
| Orvyn | 15 | 0 | 3 |

- **Orvyn landed no broken code.** The script did in 5 runs, each time because no test noticed: all 3 of `rename`, one of `receipt` and one of `prices`. In that one of `prices` an agent's own work was already wrong, so it says little about working together.
- **The change made after the first round is what got `rename` right.** All 3 times the tests passed, and Orvyn sent the change back because code that had just landed uses the renamed field. It did so in 10 of the 18 runs.
- **Orvyn stopped 3 times, and the script never did.** In `cents` and `prices` both agents had fixed the same thing. The landed code was right and complete, but Orvyn still asked for a person, because the second agent had a blocked change and nothing left to hand in. In `receipt` the agent resolved a conflict by keeping its own version, and Orvyn never recorded that, so the same conflict came back. We fixed that bug after this round, and gave the new check 2 minutes instead of 20 seconds, since on a very busy computer it ran out of time in our tests. We have also changed the first case since: Orvyn now closes such a change itself. The numbers are from before all three.
- **Orvyn cost more.** In these 18 runs its agents took 836,000 new tokens in and 171,000 out, against 674,000 and 111,000 for the script, and 1,141 seconds against 656.
- **An early warning came in time once.** In one run of `async` a preview named the failing test before either agent had handed in. In one of `prices` it came after both had.
- **Stating assumptions did not help.** Orvyn refused 10 of the 13 the agents tried, and we saw no sign that the other 3 changed a result.
- **In the 2 pairs that go well together** all four ways got all 6 runs right, and Orvyn blocked nothing.

Three runs of a pair are still few, and the difference between 15 and 13 is small. That no broken code landed is the clearer result.

## What the first round says

Claude Haiku at low effort, one run of each pair, on 24 December 2026, before the change. Every run is in [together/first](together/first). Of the 6 pairs that break each other:

| | Works | Broken code landed | Stopped for a person |
|---|---|---|---|
| Git alone | 0 | 6 | 0 |
| Git and tests | 0 | 1 | 5 |
| Git and tests, sent back | 5 | 1 | 0 |
| Orvyn | 4 | 1 | 1 |

- **A script that sends failures back did as well as Orvyn here, or better.** One run per pair is too few to rank the two. What they cost was close: 294,000 new tokens in and 38,000 out for the script, 299,000 and 31,000 with Orvyn.
- **Only Orvyn got `rename` right.** No test notices that break, so all the other ways landed it. With Orvyn the agent that renamed the field was shown who uses it and told the other, and Orvyn told that agent again when the change landed.
- **Orvyn landed broken code in `receipt`.** It tells agents that code they rely on has changed only while they have work that has not landed. Here that work had landed a second before, no test noticed, and nobody was told.
- **Orvyn stopped in `async`.** The guard declined one command that writes files, and the agent gave up. The guard declined commands of the plain agents too, and they went on in another way.
- **How the 4 worked:** in `cents` the merge line blocked the change and the agent fixed it. In `rename` and `prices` one agent told the other. In `unknown` the agent knew of the other's task and wrote code that fits both.
- **Previews never warned.** Each run took less than half a minute, so work landed before a preview could say anything. These pairs say nothing about them.
- **Orvyn did not get in the way** in the 2 pairs that go well together. All four ways got both right.

## Run it

`npm test` checks the pairs without a model: each side is right alone, Git merges the two, together they are wrong only where we say so, and code that fits both exists. It also runs scripted agents through all four ways.

Then run the agents. This uses your plan. `ORVYN_CHEAP=1` takes a small model at low effort.

```bash
ORVYN_CHEAP=1 node bench/together.ts --provider claude --model haiku --repeats 3
```

```bash
npm run bench:report
```

## What it cannot show

- We chose the pairs so that most of them break. They say what happens when tasks clash, not how often tasks clash in real work.
- It is a very small shop, and we wrote it, the tasks and the hidden tests.
- In most of the pairs one agent works in a new file, so Git has no conflict to find. Conflicts are what Git is good at.
- The seconds of the first two ways leave out merging and testing, which come after the agents are done. For the other two they are in there.
- The script that sends failures back is ours. It says what Orvyn says, but not which change caused the failure, and it only starts once both agents are done.
- With Orvyn a small model also gives each task a title. Its few tokens are not counted.
- Agents vary a lot between runs, so a single run of a pair is an example and not a rate.
- A run in which the provider failed, such as at a usage limit, is not saved. Every other run is, whatever came out.
