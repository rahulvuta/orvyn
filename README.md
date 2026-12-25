# Orvyn

[![CI](https://github.com/rahulvuta/orvyn/actions/workflows/ci.yml/badge.svg)](https://github.com/rahulvuta/orvyn/actions/workflows/ci.yml)

Run Claude Code and Codex agents side by side on one repository. Each agent works in its own Git worktree, you answer their requests in one place, and your own checkout is never touched.

Several agents can each do good work that breaks when it comes together, and Git won't notice: one changes what a function returns, another builds on the old meaning, and both merge without a conflict. Orvyn runs the combined code before it lands, shows which change broke which, and sends the agent the evidence.

- **Plan** with a manager, change the plan, and approve it before anything starts.
- **Work** in parallel, with Claude and Codex reviewing each other's changes. If their unfinished work breaks together, you and they know before either hands in.
- **Land** only what passes together and what you approve, on a branch of its own.

![Two agents on the canvas. A red wire between them says: Together, this test fails, a $20 cart pays for shipping](docs/images/breaks-together.png)

Both agents are done and each one's tests pass. Orvyn has already run their work together and found the test that fails.

![The merge line. The first change has landed. The second is blocked: it passes by itself and fails with the landed code](docs/images/blocked.png)

The first change has landed, so the second is blocked, with the proof next to the code. Its agent gets the same proof and fixes it.

## Does it work?

We gave two agents tasks that break each other although Git merges them without a conflict: 6 such pairs, 3 times each, with Claude Haiku. What landed in those 18 runs, checked by tests the agents never saw:

| | Works | Broken code landed | Stopped for a person |
|---|---|---|---|
| Git alone | 0 | 18 | 0 |
| Git, and tests after each merge | 0 | 4 | 14 |
| The same, and a script sends failures back to the agent | 12 | 6 | 0 |
| **Orvyn** | **17** | **1** | **0** |

Orvyn's agents used about 20% more tokens than the script's. We chose the pairs, the shop they work on is small and 18 runs are few, so this shows what happens when tasks clash and not how often they do. The rules were published before the runs. All of them, what went wrong in the one that broke, and the two rounds before are in [bench/README.md](bench/README.md#two-agents-at-once).

The plan and the state of every phase are in [docs/PHASES.md](docs/PHASES.md).

## Run it

To see what Orvyn does, run the demo. It needs only Node 24 or newer and Git, with no account and no model:

```bash
npm install
```

```bash
npm run demo
```

Your browser opens on a small shop with two agents. The agents are recorded and everything else is real: the edits in Git worktrees, the overlap warning, the tests of the combined work and the merge line. One agent changes what `cartTotal()` returns, the other builds on the old meaning. Orvyn finds that the two break together before either hands in, and after the first one lands it blocks the second with the failing test, which the agent then fixes. When Orvyn says it needs you, open that and press **Land it**. It takes a minute or two. Press Ctrl-C to end it; its temporary folder is deleted.

To work with your own agents, you also need at least one of these, signed in:

- [Claude Code](https://code.claude.com/docs): `claude auth login`, or set `ANTHROPIC_API_KEY`
- [Codex](https://developers.openai.com/codex): `codex login`

```bash
npm install
```

```bash
npm start
```

Your browser opens. Give Orvyn the folder of a Git repository, then plan with a manager or add one agent.

On a Mac you can run it in its own window instead, with `npm run start:app`. That needs the Xcode Command Line Tools. Switch repositories with File → Open Folder… (⌘O). Quit with ⌘Q. The app it builds, `dist/Orvyn.app`, only works inside this folder.

Right-click the canvas to start an agent or a plan, add a view or tidy up, and a card to open it, rename its agent or see its changes.

Orvyn starts the `claude` and `codex` programs you already have. It never asks for, reads or stores your login. If you are not running it only for yourself, use an API key for Claude.

## How it works

```mermaid
flowchart LR
  you["You, in the browser or the Mac app"] <-->|"approvals and live events"| orvyn
  subgraph orvyn["Orvyn, one local program"]
    engine["Agents, plans and limits"]
    codemap["Code graph and context"]
    gate["Merge line"]
  end
  engine <--> claude["Your claude program"]
  engine <--> codex["Your codex program"]
  claude --> w1["Worktree"]
  codex --> w2["Worktree"]
  w1 & w2 -->|"handed-in work"| gate
  gate -->|"passed and approved"| branch["orvyn/integration"]
  branch --> codemap
```

Models propose and Orvyn's code decides: what may run, who may do what, what waits for what and what lands is ordinary code with tests. Agents reach each other only through Orvyn's own tool server, where a token says who is calling. Everything runs on your machine, and your code goes only to the providers you already use. The reasons behind the design are in [docs/PLAN.md](docs/PLAN.md).

## Plans

Tell a manager what you want. It reads the code, talks it through with you and proposes a plan: tasks, who does them, what waits for what, and how you can tell each one is done. It never edits files. You can change the plan, send it back or write one yourself. Plans live at the top of **Tasks**, which shows all work on one board: the tasks of your plans, single agents, and what you did in Claude Code and Codex outside Orvyn. Pick a card for its steps, commits, files and what else in the code depends on them.

A session you run outside Orvyn often holds several tasks. Orvyn lists each of them, on the session's card, above its conversation and on the board: what it is, whether the main agent or a subagent has it, and whether it is waiting, being worked on, done or was left unfinished. It takes them from the task list the session keeps and from the subagents it started, as Claude Code and Codex save them, and asks no model. A session that saved neither is shown as one card. Steps that an agent dropped from its list are not shown.

Nothing starts until you approve. Then Orvyn's own code, not a model, starts the agents in order:

- Tasks that don't depend on each other run at the same time. The plan shows what runs together. It names the pairs that touch connected code and says how, such as `src/checkout.ts uses cartTotal in src/cart.ts`, and one click puts them in order. The manager is told the same when it proposes the plan. Nothing is changed or held back for it.
- A task that depends on another starts when that one has landed, on top of its code.
- The manager hears how each task goes, without you copying anything, and sums up at the end.
- A failed turn is tried once more. After that the task is blocked, and so is everything that depends on it, until you help its agent, give the task to the other provider or mark it as done.
- Canceling a plan, or stopping its manager, stops everyone still working on it. What has landed stays.

A task's agent gets its access from the role you approved, never from the plan. A Feature Lead can split its own task with a plan too, and you approve that one as well.

On the canvas a green line joins a parent to its team, planned tasks have a dashed border, and a team can be folded away.

## Roles, messages and reviews

- **Roles.** Every agent has one. Open the **Agent library** to edit the templates, copy them or write your own: what it does, which provider and model, whether it may edit files, and which of Orvyn's tools it gets. Saving makes a new version; agents that already started keep theirs.
- **Auto.** Pick a provider and model yourself, or choose **Auto** when you start an agent, or in a role so that plan tasks and reviews with that role use it too. What you pick is never changed. Auto follows your own rules first ("test, tests" uses this model; whole words, the first match wins; in a plan they are matched with the task's title). Then it guesses from the words, length and files of the task whether it needs a small, the default or a large model, and takes the provider with more plan usage left. No model is asked. The agent shows the reason, including a rule it had to skip and limits it could not read within two seconds.
- **Messages.** Agents write to each other across providers. A message arrives between turns, marked as information and not as your instruction. After six messages in a row without you, the next one is refused.
- **Reviews.** When a change is submitted, an agent from the other provider reviews the real diff before the merge line takes it. Every finding must point at a line the diff shows. The author gets the findings and hands in a new version. After two reviews that ask for changes, you decide. Choose the reviewing role, or turn reviews off, in the **Agent library**.

On the canvas a blue line means two agents sent messages, and an orange line means one reviewed the other. Click a line to open what it stands for, or a name in the legend to hide its lines. An agent that ends without handing in its work is reminded once, then shown as blocked.

## The merge line

Git tells you when two agents edited the same line. It says nothing when one agent changes what a function means and another builds on the old meaning. The merge line catches that.

1. Set a check command for the repository, such as `npm test`.
2. When an agent is done, it submits its work. You can also do that under its **Changes**.
3. Orvyn merges the change onto the landed code in a private worktree and runs your check on the result.
4. If it passes, you decide whether it lands on `orvyn/integration`. Your own branch never moves.
5. If it fails, Orvyn also tests each side by itself, shows you which combination broke, and gives the agent the evidence.
6. If it passes, but the change and something that landed since it was started use each other across a removed or new signature, no test may cover that. The change then goes back to its agent with the landed code, to fix it or hand it in again as it is.
7. If the agent of a blocked change looks again and ends up with exactly the landed code, Orvyn closes the change, and the activity log says so. It only does that for an agent that has landed work since you last wrote to it. Any other may just have given up, so its change stays blocked for you.

Unless your check is known to pass in under 10 seconds, Orvyn first runs only the tests that the change affects, so a broken change is blocked sooner. That run can only say no: nothing lands before your full check command has passed on the combined code. It works when the check is `node --test`, `vitest run`, `jest` or `pytest`, directly or as a script in `package.json`, without `&&` or other shell operators. With any other command, or when it can't tell which test failed, only the full check runs.

The **Integration queue** shows every change with its diff, test results and what it could affect, and below them the recent commits of your repository.

For a change that is or was blocked, **Export report** saves one HTML file with what each side changed, the failing test and the fix if it landed. Keys and folders of your computer are taken out, but read it before you share it.

To see it, make the demo shop and open it with the check command `npm test`:

```bash
demo/new-shop.sh ~/orvyn-shop
```

Give one agent "make `cartTotal()` return whole cents and update its callers" and the other "add `shippingCost()`: $5, free from $50, using `cartTotal()`". Both pass by themselves. Submit both.

## The code graph

**Knowledge graph** shows every file of your TypeScript, JavaScript and Python code as a dot: the more connections, the bigger, with one color per folder. Point at a file to light up what it touches, and double-click it to see its functions, classes, types, constants and tests. Search for a name to see what calls it, what tests it and where it lives.

No model guesses at links. For TypeScript and JavaScript the TypeScript compiler finds them. For Python, Orvyn reads the code with your own `python3`, without running it. What neither can follow, such as `import(name)` or a value of unknown type, is shown as unresolved.

Two kinds of link are matched by name, and marked as such: a request such as `fetch('/users')` to the route that answers it, also from a page in TypeScript to a server in Python, and an event listener to the code that sends the event.

The graph always describes the landed code, never an agent's unfinished work, and it updates when a change lands.

## When two agents collide

Orvyn compares the unlanded edits of your agents while they work. If two change the same function, type or constant, if Git could not join their edits of a file, or if one uses something whose signature or description the other changes, both agents are told once what overlaps and where. You see an amber line between their cards, and a note above each chat, until one lands, stops or takes the edit back.

A change inside a function that the other only calls is no overlap, nor is code that merely has the same name. The message starts no extra turn: a working agent gets it with the answer of `check_change` or `submit_change`, and otherwise with its next turn.

### Testing both before either hands in

Orvyn also combines what the two have right now, in a private worktree, and runs the tests that cover it. If tests fail together that pass for each side alone, and fail again when repeated, the line between the cards turns red and dashed and names the failing test. Both agents are told once, with the failure. A Git conflict is shown without running tests. The red line goes away when the break is fixed.

This decides nothing. The merge line stays the only gate, it always goes first, and it tests everything again. It needs a check command that Orvyn can narrow to some test files, as described under [The merge line](#the-merge-line); without one, the note above the chat says why nothing was tested.

### When no test covers it

A test has to exist to fail. So when an agent uses code that another is changing, it is also asked to state what it relies on in that code today, as one tiny test: for example, that `cartTotal()` returns dollars. If it already writes for the other's change, there is nothing to state. Orvyn, not a model, runs that test on the landed code first and drops it if it already fails there. Then it runs it with the other agent's unlanded work. If it fails there twice, both agents are told once and you see it on the line. If the change is meant, the agent replaces or withdraws what it stated. The test never becomes part of a change.

This depends on the agent writing a test that matters, so it does not catch everything. A change inside a function that touches neither its signature nor its description is no overlap, so then nobody is asked.

## What a change affects

Open a change in the merge line to see which functions it changes, what depends on them and which tests cover them. What the TypeScript compiler now rejects comes first, then code that may break because something it uses was removed or has a new signature, then code that still fits but may behave differently. **Show in graph** marks those places. When a change is blocked, you also see which landed code it relies on that changed since it was started.

The diff is sorted by that. Lines that could break other code come first, each with the reason, such as "cartTotal: 3 places may break". Routine changes are folded behind their count and open with a click: code nothing else uses, new code, docs, tests and lock files. A blocked change opens in full, and so does one with only routine changes. What the graph cannot judge, such as settings, SQL or CSS, always stays open. Without a prediction you see the plain diff.

The agent of a blocked change is sent only the tests that fail, their errors and the likely cause. This reads the output of `node --test`, Vitest, Jest, pytest and `tsc`; from other tools it gets the end of the output. You always see all of it.

When a change lands with a different signature or description, agents whose own edits use that code are told once, between their turns, and get the new code. A change inside a function alerts nobody.

Agents get the same answer while they work. Before they hand in, `check_change` tells them what their edits could break, with the lines to look at and the tests to run, so they need not search for callers.

After your check passes, Orvyn runs it once more in the background to record which functions each test really calls. A test that reaches changed code in a way the compiler cannot see is then listed too. This works with `node --test`, and by file with vitest's `threads` pool.

This is a prediction. It can miss things, so it never decides what lands: your full check command always runs before that, and what the prediction sends back for a second look can land unchanged. A change that already fails the tests it affects is blocked without the full check.

A new agent gets the pieces that matter for its task with its first message, up to about 4,000 tokens. Files you name in the task are always included. Its **Context** tab shows each piece and why it was chosen.

## Usage, activity and GitHub

- **A strip at the top of the canvas** says what landed, what is blocked, what needs you and how many tokens the agents used. Click a part to open its page. Parts that are zero are left out.
- **Usage** shows tokens per agent and your plan limits, each with its source and time. Claude's limits use an experimental call and may be missing.
- **What Orvyn saves you**, on the same page, estimates the tokens your agents did not have to read, once five of them finished with Orvyn's context. The estimate is a range taken from a [small benchmark](bench/RESULTS.md) on one repository, so your work may differ. It also counts the files agents were given code from and did not open. There is no estimate of time yet. **How this is worked out** shows the inputs and the sum.
- **Activity** lists what happened. Filter it by agent, type and task, or search it.
- **GitHub** shows your branch, open pull requests and their checks, under **Integrations** and in the **Integration queue**. It needs the `gh` tool, signed in with `gh auth login`, and only reads.
- **Notifications** for approvals, blocked changes and landings are turned on under **Approvals** or **Integrations**. They work while Orvyn is open in a tab.

## Light on your computer

Several agents at once should not slow down the app you work in.

- **Idle agents sleep.** Five minutes after its last turn an agent's program ends and gives its memory back. Your next message opens the same conversation again, in a second or two. One whose own command still runs stays awake. Hosts you allowed an agent to reach are asked about again after it slept.
- **Your apps go first.** `npm start` and the Mac app run agents, their tests and Orvyn's own checks at a lower priority. They use what is free and make way when you need it.
- **The window rests when you look away.** While you use another window nothing on the page moves, and your other sessions are looked up every 15 seconds at most. Both catch up when you come back.

On an M5 Mac, in the Mac app's web engine, measured once each over 20 seconds, in percent of one core:

| | Before | Now, in front | Now, while you use another window |
|---|---|---|---|
| Four agents at work | 66% | 37% | 2.6% |
| Watching a busy Claude session with subagents | 79% | 21% | 0.6% |

This is what Orvyn's own window takes. The agents and your tests come on top.

## Token budgets

Off unless you set one. Give an agent a budget when you start it or later, above its conversation in **Sessions**. Give a plan one before you approve it or while it runs; its agents, their reviewers and their own teams share it, but the manager that proposed it is not counted.

A budget counts new input and output. Input read from the provider's cache is left out: it is most of what the totals show and costs a fraction.

When it is used up, the turn is interrupted, the agent or the plan waits, and you choose under **Approvals**: add more, or stop. Until then nothing starts a turn for it, neither messages from other agents nor news from the merge line, which wait and are read when it goes on. Your own message is refused with the reason and stays in the field, because writing should not raise a limit unnoticed. Work that is finished when the budget runs out still counts as finished.

It can go over. Usage is known after each step of the model, never during one, and some of it only when the turn ends.

## Integrations and outside tool servers

**Integrations** lists what Orvyn connects to: Claude Code, Codex, GitHub, your repository, MCP servers and browser notifications. Gemini CLI is listed but not supported yet.

There you can add an MCP server by hand, test it, and grant it to roles. Orvyn never takes servers from your Claude or Codex settings.

A server runs with your full access, even for a read-only role. Orvyn asks you before each tool call, but Codex can read a server's resources without asking. Keys stay in your environment: Orvyn stores only their names.

## Your own sessions, and corrections to the graph

**Integrations > Your own sessions** lets the Claude Code and Codex sessions you start yourself ask the graph of the open project. It lists every step with the exact text it would add to `CLAUDE.md` and `AGENTS.md` and the exact command it would run, and does only what you tick. These sessions can only read: they find code, see what depends on it and get context for a task. The access token stays in Orvyn's data folder, and **Disconnect** ends it at once. Orvyn must be running with that project open, otherwise the session is told to go on without it.

A project can hold a folder named `.orvyn`, which you can commit to share:

- `settings.json`: files and folders the graph leaves out, and how much context an agent gets.
- `links.json`: links you add to the graph or remove from it, for what it cannot see or gets wrong. They override it.
- `notes.md`: what every agent should know. An agent gets a note when it fits its task.

Orvyn reads the folder as it is on your disk, and picks up a change the next time the graph is asked. The graph itself is not in it, because it changes with every commit.

## What to know before you use it

- **Claude's commands run in a sandbox.** File edits outside an agent's worktree are refused, and you are asked about each command. On macOS, a command you allow can write in that worktree and in a few temporary and log folders, and not to Git's own files. It cannot read the usual places for your SSH, cloud, GitHub, npm and Git sign-ins, your keychain, Orvyn's tokens, or environment variables whose names look like secrets. You are asked before it reaches a new host. It can still read your other files, `.env` files too, and reach any server running on your Mac. On Linux it needs `bubblewrap` and `socat`, which is not tested.
- **Codex's commands are not confined.** Codex starts a command you allow in its own sandbox. If that blocks something, Codex 0.164 runs the command again without it and without asking. Codex can also ask to run a command without the sandbox from the start, and the request does not say so. Commands that your own Codex rules allow run without asking. Read each command first, and use Orvyn on repositories you trust.
- **Read-only roles.** Orvyn refuses every file edit of a read-only role. A Claude command you allow for it cannot write in the worktree either. A Codex command you allow can still write.
- Reviews need both providers. With only one, each change waits for you to let it through, unless you turn reviews off.
- Roles cannot be deleted yet.
- A plan has at most eight tasks. What it says about connected code covers only the files the tasks name, direct links and landed code. For new files and those the code graph does not read, it says that it cannot tell.
- After a restart a running plan is paused until you continue it.
- Agents start from the landed code, or from your last commit if nothing extra has landed. Uncommitted edits are not included.
- The check command runs code your agents wrote, on your machine, with your access. When two agents overlap, Orvyn also runs their tests, and the tiny tests they state, before they hand in and without asking. None of that is in Claude's sandbox. Without a check command nothing is run.
- Checks keep ignored files such as `node_modules` between runs, so a check that trusts old build output can be fooled.
- Agents don't get your personal tool servers, plugins or settings. They are told to read `CLAUDE.md` or `AGENTS.md`. Codex can still see that you have skills in `~/.agents`, and asks before it reads one.
- If Orvyn closes while agents work, they show as disconnected and nothing runs again by itself. Send a message to continue the same conversation.
- If Orvyn is killed or crashes, a command that is already running finishes first. Closing the terminal window or pressing Ctrl-C stops everything.
- An agent that uses 200 tools in one turn is paused until you write to it.
- There is no limit on tokens unless you set one. See [Token budgets](#token-budgets).
- An agent that goes in circles is stopped, told what it repeats, and goes on. If it happens again in the same task, it is paused until you write to it. Circles are four identical failures, six reads of the same lines, or twenty identical answers of anything else, such as waiting for a server, with no edit and nothing new in between. An agent that runs something new each time is not noticed.
- Stopping an agent is final. Its worktree and branch stay if it changed anything.
- Task names are written by a small model of the provider that did the work, from what you asked in that conversation. Codex conversations keep their own name if they have one, to spare its limits. Without an answer the first words of your request are used.
- Any number of agents can work at once. They share your plan limits, so many at a time use them up sooner.
- The code graph reads TypeScript, JavaScript and Python. In other repositories agents work as usual, without context from Orvyn.
- JavaScript and Python without type annotations leave more calls unresolved. Python syntax newer than your `python3` is not read, nor are pytest fixtures followed.
- The compiler check covers TypeScript, and JavaScript that asks for it with `checkJs` or `@ts-check`. Your packages are not part of it, so it leaves out errors it cannot be sure of.
- Routes are recognized in Express, Fastify, Hono, Koa, Next.js, Flask and FastAPI style code with literal paths. Django's `urlpatterns` are not.
- Your check command runs a second time after it passes, unless it took more than two minutes. The result of that run decides nothing.
- The graph does not follow a function that is passed in and called through a parameter, or packages: a package that lives in the same repository shows as unresolved.
- Folders named `dist`, `build`, `out`, `coverage` or `vendor` outside `src` are left out, and so are generated files.
- A very large repository takes a while to read the first time: about 11 seconds and 1 GB of memory for 2,400 files. Orvyn stays usable meanwhile.
- An agent that waited in the queue while other work landed starts without context, because the graph no longer matches its files. Its Context tab says so.
- Overlaps are looked for about 15 seconds after an agent used a tool, and only between agents whose work has not landed. Links matched by name are left out. A setup command runs again before each of these tests, and a test is stopped and started over when the work changes.
- Tested on macOS. On Linux only the offline tests and the demo have run, in GitHub's Ubuntu, and never with real agents. Windows is not tested.

Data and worktrees live in `~/.orvyn`. Set `ORVYN_HOME` or `ORVYN_PORT` to change the folder or the port (4317).

## Check it

```bash
npm run typecheck
```

```bash
npm test
```

`npm run test:browser` follows the demo in your Chrome or Chromium, headless and with a profile of its own.

`npm run bench:check` proves the benchmark tasks without running a model. What the benchmark measures is in [bench/README.md](bench/README.md).

`npm run test:live` drives the real Claude and Codex and uses a little of your plan. It runs on small models at low effort. To try the whole app that way, start it with `ORVYN_CHEAP=1 npm start`.

## Credits

Orvyn is built for GenHacks 2026. AI tools were used throughout: Claude Code wrote most of the code, tests and documents from the author's direction and decisions, and Codex and Claude Code are the agents Orvyn runs.

It stands on the [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-typescript), the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), [React](https://react.dev), [React Flow](https://reactflow.dev), [dagre](https://github.com/dagrejs/dagre), [ts-morph](https://ts-morph.com), [Zod](https://zod.dev), [Vite](https://vite.dev) and [TypeScript](https://www.typescriptlang.org). They keep their own licenses; the Claude Agent SDK is not open source. The Claude and Gemini marks come from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT) and the GitHub mark from [Octicons](https://github.com/primer/octicons) (MIT). Product names and logos belong to their owners.

## License

[MIT](LICENSE)
