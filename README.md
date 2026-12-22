# Orvyn

Run Claude Code and Codex agents side by side on one repository. Each agent works in its own Git worktree, you answer their requests in one place, and your own checkout is never touched.

Orvyn is being built in phases. Today it covers sessions, approvals, worktrees, the merge line and the code graph. Roles and messages between agents come next: see [docs/PHASES.md](docs/PHASES.md).

## Run it

You need Node 24 or newer, Git, and at least one of these, signed in:

- [Claude Code](https://code.claude.com/docs): `claude auth login`, or set `ANTHROPIC_API_KEY`
- [Codex](https://developers.openai.com/codex): `codex login`

```bash
npm install
```

```bash
npm start
```

Your browser opens. Give Orvyn the folder of a Git repository, then add an agent.

Orvyn starts the `claude` and `codex` programs you already have. It never asks for, reads or stores your login. If you are not running it only for yourself, use an API key for Claude.

## The merge line

Git tells you when two agents edited the same line. It says nothing when one agent changes what a function means and another builds on the old meaning. The merge line catches that.

1. Set a check command for the repository, such as `npm test`.
2. When an agent is done, open its **Changes** and submit them.
3. Orvyn merges the change onto the landed code in a private worktree and runs your check on the result.
4. If it passes, you decide whether it lands on `orvyn/integration`. Your own branch never moves.
5. If it fails, Orvyn also tests each side by itself, shows you which combination broke, and gives the agent the evidence.

To see it, make the demo shop and open it with the check command `npm test`:

```bash
demo/new-shop.sh ~/orvyn-shop
```

Give one agent "make `cartTotal()` return whole cents and update its callers" and the other "add `shippingCost()`: $5, free from $50, using `cartTotal()`". Both pass by themselves. Submit both.

## The code graph

**Graph** in the header shows your TypeScript code as folders. Open one to see its files, and a file to see its functions, classes, types, constants and tests. Search for a name to see what calls it, what tests it and where it lives.

The TypeScript compiler finds every link; no model guesses. What it cannot follow, such as `import(name)` or a value typed `any`, is shown as unresolved. The graph always describes the landed code, never an agent's unfinished work, and it updates when a change lands.

A new agent gets the pieces that matter for its task with its first message, up to about 4,000 tokens. Files you name in the task are always included. Its **Context** tab shows each piece and why it was chosen.

## What to know before you use it

- **A command you allow is not confined.** File edits outside an agent's worktree are refused, but a shell command you allow can reach anything you can. Read it first. Use Orvyn on repositories you trust.
- Agents start from the landed code, or from your last commit if nothing extra has landed. Uncommitted edits are not included.
- The check command runs code your agents wrote, on your machine, with your access.
- Checks keep ignored files such as `node_modules` between runs, so a check that trusts old build output can be fooled.
- Agents don't get your personal tool servers, plugins or settings. They are told to read `CLAUDE.md` or `AGENTS.md`.
- If Orvyn closes while agents work, they show as disconnected and nothing runs again by itself. Send a message to continue the same conversation.
- Stopping an agent is final. Its worktree and branch stay if it changed anything.
- At most four agents work at once. The rest wait.
- The code graph reads TypeScript only. In other repositories agents work as usual, without context from Orvyn.
- The graph does not follow a function that is passed in and called through a parameter, or packages: a package that lives in the same repository shows as unresolved.
- Folders named `dist`, `build`, `out`, `coverage` or `vendor` outside `src` are left out, and so are generated files.
- A very large repository takes a while to read the first time: about 11 seconds and 1 GB of memory for 2,400 files. Orvyn stays usable meanwhile.
- An agent that waited in the queue while other work landed starts without context, because the graph no longer matches its files. Its Context tab says so.
- Tested on macOS only.

Data and worktrees live in `~/.orvyn`. Set `ORVYN_HOME` or `ORVYN_PORT` to change the folder or the port (4317).

## Check it

```bash
npm run typecheck
```

```bash
npm test
```

`npm run test:live` drives the real Claude and Codex and uses a little of your plan.
