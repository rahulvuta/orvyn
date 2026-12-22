# Orvyn

Run Claude Code and Codex agents side by side on one repository. Each agent works in its own Git worktree, you answer their requests in one place, and your own checkout is never touched.

Orvyn is being built in phases. Today it covers sessions, approvals and worktrees. Roles, messages between agents, the merge queue and the code graph come next: see [docs/PHASES.md](docs/PHASES.md).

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

## What to know before you use it

- **A command you allow is not confined.** File edits outside an agent's worktree are refused, but a shell command you allow can reach anything you can. Read it first. Use Orvyn on repositories you trust.
- Agents start from your last commit. Uncommitted edits are not included.
- Agents don't get your personal tool servers, plugins or settings. They are told to read `CLAUDE.md` or `AGENTS.md`.
- If Orvyn closes while agents work, they show as disconnected and nothing runs again by itself. Send a message to continue the same conversation.
- Stopping an agent is final. Its worktree and branch stay if it changed anything.
- At most four agents work at once. The rest wait.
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
