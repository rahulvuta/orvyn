# Benchmark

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
- It measures one agent alone, not several working together.
- Seconds depend on what else the computer is doing. Run it on a quiet machine, and trust tokens more than time.
- "Looks" counts reading commands and tool calls, so one command that reads five files is one look.
- A run in which the provider failed, such as at a usage limit, is not saved. It says nothing about either way of working.
- Every saved run is published in [results](results), with the agent's patch, whether it passed or not.
