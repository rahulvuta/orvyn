# Orvyn: implementation plan

Status: **built** · GenHacks, AI / Agentic Systems / Cybersecurity / Dev Tools track

This plan was written before the build. Where the code went another way, the text says **now** and keeps what was planned.

The build steps are in [PHASES.md](PHASES.md). This file holds what they rely on: scope, evidence, architecture, contracts, UX, safety, testing, demo and decisions.

Evidence labels: **[ran]** I executed it on this machine. **[docs]** official documentation or generated protocol types. **[vendor]** a product's own marketing. **[assumed]** not verified yet.

## 1. What we are building

Orvyn is a local control plane that turns separate coding agents into one coordinated team on a shared repository.

One sentence for judges: *Git tells you when two agents edited the same line. Orvyn tells you when they broke each other's assumptions, and stops the merge.*

### The slice that must work

1. Open a real repository. Orvyn indexes it into a source-linked graph. (Planned for TypeScript; **now** TypeScript, JavaScript and Python.)
2. Ask a manager agent for a feature. It returns a plan, and you approve it.
3. Claude and Codex workers run in separate Git worktrees, each given a small context pack from the graph.
4. One provider reviews the other's real diff.
5. Both changes enter a queue. They merge cleanly in Git but fail when combined. Orvyn blocks the merge and names the affected code.
6. The responsible agent fixes it, the checks pass, you approve, and the change lands.

Everything else is secondary to this path.

### Scope

| Tier | Contents |
|---|---|
| **P0, must work** | Two real providers, canvas with true status, approval inbox, worktrees, custom roles, cross-provider messages, manager with plan approval, one-way peer review with a revise loop, TypeScript graph, context packs, serial validated merge queue, measured results |
| **P1, high value** | Incremental graph updates, impact highlighting, event triggers, stale-context alerts, usage panel, activity search |
| **P2, stretch** | Architecture debate, GitHub status, third-party MCP registry, native subagent display, saved team templates, command palette |
| **P3, after the hackathon** | More providers and languages, competing implementations, attaching to outside IDE sessions, desktop packaging, multi-user, cloud sync, Obsidian export |

**Now:** P0 and P1 are built, with one event trigger (change submitted → review). Of P2, GitHub status, outside MCP servers and a Ctrl/Cmd+K search over pages, agents and changes are built; subagents are shown only for your own Claude Code chats, and Orvyn's agents run with them off. Architecture debate and saved team templates are not built. Of P3, JavaScript and Python, listing and continuing your own local sessions, and a Mac app window are built; the rest is not.

Moved up from the spec: the **approval inbox** is P0, because an agent waiting on an approval nobody can see simply hangs.

## 2. What the research found

### Competitors

| | Morphy | Conductor | GitNexus | Foremerge | GitHub merge queue | Orvyn |
|---|---|---|---|---|---|---|
| Canvas | Yes [vendor] | No canvas mentioned | Not its purpose | No graphical interface [docs] | Not its purpose | Yes |
| Claude Code and Codex | Yes, plus many more [vendor] | Yes, plus Cursor [vendor] | Serves both over MCP | Yes, plus Cursor, Gemini CLI, Copilot CLI, OpenCode and Goose [docs] | Any author; it works on pull requests [docs] | Yes, only these two |
| Isolated work | Worktree, opt-in per chat [vendor] | Isolated workspaces [vendor] | Not mentioned | Works with your worktrees, can create one; optional [docs] | Pull request branches [docs] | Always, for every writing agent |
| Custom roles | Not mentioned | Not mentioned | No | Not mentioned | Not mentioned | Yes |
| Manager that delegates | Partly: its assistant can start and check other chats [vendor] | Not mentioned | No | Not mentioned | Not mentioned | Yes, with plan approval |
| Shared code graph | Not mentioned | Not mentioned | Yes, its core | A graph of the tasks, plans and symbols that agents declare, not read from the code [docs] | Not mentioned | Yes, read from the code |
| Merge handling | Copies files into your folder or commits to the chat's branch [vendor] | Review and merge [vendor] | Reports a diff's impact | Warns of clashing plans before code; runs a registered check on one change, or on request on two merged; never merges [docs] | Tests each pull request with the target and those ahead of it, then merges [docs] | Queue that tests the *combined* state |
| Approvals in one place | Per chat [vendor] | Not mentioned | No | Not for commands; agents can approve how a conflict is resolved [docs] | Required checks and write access to queue [docs] | Yes |
| Licence | Closed [vendor] | Not stated on its site | PolyForm Noncommercial | Apache 2.0; a paid cloud service across machines [docs] | Part of GitHub: public repositories of organizations, or private ones on Enterprise Cloud [docs] | MIT |

The Foremerge and merge queue columns were read on 23 December 2026, the others when this was planned.

Where these two do the same as Orvyn or more:

- [Foremerge](https://github.com/naw103/foremerge) also gives agents in separate worktrees a shared picture and messages, and its `validate-pair` also tests two changes merged together [docs]. It does more in two ways: it warns on the *plans*, before any code is written, and it serves seven agent tools. Its own small benchmark (two agents, one Python library) reports 68 of 72 colliding runs broken without coordination and 2 of 72 with it, and 1 of 72 with a plain shared notes board [vendor]. It only compares what agents declare, and it does not start agents, queue changes or merge them [docs].
- [GitHub's merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) also tests the combined state and keeps a failing change out [docs]. It does more: it can build several groups at once (up to 100), serves a whole team on any machine, uses your existing CI, and merges into the real branch. Orvyn tests one change at a time, on your machine, and lands on `orvyn/integration`. What Orvyn adds is before a pull request exists: it tests the unfinished work of two agents together while they still edit (**now**, src/server/previews.ts), it runs the agents, sends a failure back to the one responsible, and uses the code graph to say what likely caused it.

"Not mentioned" means the pages I read don't discuss it, not proof that it is absent.

What this means:

- A canvas that runs several agents is **no longer novel**. Don't lead the pitch with it.
- Code graphs over MCP also exist. A paper on one such system, Codebase-Memory, reports about 10x lower token cost **but 83% answer quality against 92%** for ordinary file exploration. Our benchmark must report quality beside tokens.
- The open space is the **link between the two**: a graph that knows what each active agent assumes, feeding a merge gate. (A judgement made when planning. Testing combined changes is not new, as GitHub's queue and Foremerge show; claim the link to the code graph and to the agents, not the gate alone.)
- GitNexus is the obvious shortcut, but its noncommercial licence would restrict Orvyn. We write a small extractor instead.

### Hackathon rules (read from the official page)

- Submissions close 26 Dec, 5:00 PM ET. One third-party listing says midnight; the official page wins.
- **Students only**, age 13+. Any team size. Companies cannot enter.
- The project must have started after 1 Nov 2026. This one did.
- Libraries, templates and **AI tools must be listed in the project description**.
- Judged within the track first, then overall for the top three.
- **Judging, 25% each:** impact (solves a real problem for its track), technical execution (works, and how much was built during the hackathon), creativity, presentation (video and project page are easy to understand).
- **Submit:** a project page (what it does, how it was built, tools used), a demo video of **up to 3 minutes** on YouTube or Vimeo with embedding on, a link to the code "such as a public GitHub repository", the track, and every team member added.
- The track is chosen under "Additional Info", in the dropdown named "Sponsor / Special Prizes".
- Not stated: reuse in other hackathons.

### Provider capabilities

| Capability | Codex 0.164, `codex app-server` | Claude Code 2.1.346, Agent SDK 0.3.354 | If missing |
|---|---|---|---|
| Start and stream | Works **[ran]** | Full turn completes **[ran]** | Mark disconnected |
| Interrupt | Works, turn ends `interrupted` **[ran]** | `interrupt()` with streaming input works; turn ends `error_during_execution` **[ran]** | Stop the process |
| Resume after restart | Works in a new process, history kept **[ran]** | Works in a new process, history kept **[ran]** | Keep history, offer a new session |
| Approve or deny | Both work; a declined command did not run **[ran]** | Both work through `canUseTool`; a declined command did not run **[ran]** | Read-only role |
| Call Orvyn's tools | Works over local HTTP, caller identified by token **[ran]** | Works over local HTTP, caller identified by token **[ran]** | Structured final message |
| Token usage | Per thread, cached tokens separate **[ran]** | On result messages, totalled over the turn **[ran]**; cost is a local estimate [docs] | Show "unavailable" |
| Plan limits | Used %, window and reset time **[ran]** | Not confirmed when planned; **now** read through a call the SDK marks as experimental | Show "unavailable" |
| Pick a model | `model/list` **[ran]** | `model` option [docs] | Provider default |
| Native subagents | `collabAgentToolCall`, `subAgentActivity` items [docs] | `parent_tool_use_id`, SubagentStart/Stop hooks [docs]; **now** turned off for Orvyn's agents, so no work happens out of sight | Not shown |

Findings that shape the code:

- The model in this machine's Codex config (`gpt-6.3-astra`) is **rejected for this ChatGPT account**. Orvyn must choose from `model/list`, never trust the config default.
- Codex asks permission before calling Orvyn's own MCP tools (`mcpServer/elicitation/request`). Orvyn answers yes automatically for its own server only, because that server enforces authority itself. Every other request goes to the inbox.
- By default Codex agents can reach the user's personal MCP servers, plugins and ChatGPT-connected apps. Orvyn starts app-server with `--disable plugins --disable apps` and sets `enabled=false` on each personal MCP server. The live check fails if any server but `orvyn` becomes ready.
- **`thread/resume` must send the same model, approval policy, sandbox and server settings as `thread/start`.** Without them a resumed agent got the user's personal servers back and lost Orvyn's. The live check covers this.
- Plugins add about 4,150 input tokens to every Codex call (20,935 down to 16,783 for "Reply OK"). Turning off personal MCP servers or apps saved none. The rest is Codex's own overhead.
- Claude agents run with `settingSources: []` and `strictMcpConfig: true`. The live check fails if the session lists any server but `orvyn`.
- Claude reports a user interrupt as `error_during_execution`, the same result as a real failure. The adapter must remember that it sent the interrupt, or it will show a stopped agent as a crashed one.
- A tool named in Claude's `allowedTools` skips `canUseTool`. Only Orvyn's own tools go there; anything needing a person's approval must not.
- App-server is labelled experimental. Its generated types are 751 files, so we don't commit them; the adapter notes the version its shapes came from (0.164) and the live test catches changes.
- The Codex TypeScript SDK doesn't document approvals, so we use app-server directly.

### Claude sign-in: needs a decision

Anthropic's terms say third-party developers may not offer claude.ai login or route requests through users' subscription credentials, and should use API keys. They also say an end user may sign in to the **unmodified Claude Code binary** with their own subscription. The pages don't directly address a local open-source tool that launches the user's own copy.

Design that stays on the safe side:

- Orvyn has no Claude login screen and never reads, stores or forwards credentials.
- It launches the user's own installed `claude`, which the user signed in to themselves.
- An API key in the user's environment is the documented path for anyone else running Orvyn, and the README says so.

OpenAI's pages likewise don't state a policy on third-party local clients using ChatGPT login. The same design applies.

## 3. Architecture

### Choice: a local Node service with a browser UI

```
Browser UI, or a Mac app window (React + React Flow)
   │  commands: POST          ▲  live events: SSE
   ▼                          │
Orvyn service: one Node process, bound to 127.0.0.1
   ├─ Orchestrator     tasks, plans, scheduling, limits
   ├─ Event log        append-only; everything on screen comes from it
   ├─ Policy           who may do what; approval inbox
   ├─ Graph + context  TypeScript, JavaScript and Python, search, context packs
   ├─ Integrator       worktrees, queue, checks, landing
   ├─ MCP endpoint     /mcp; a token identifies each agent
   └─ Adapters ─┬─ Claude Agent SDK → user's `claude`
                └─ JSON-RPC over stdio → user's `codex app-server`
SQLite file in ~/.orvyn        Worktrees in ~/.orvyn/worktrees
```

| Decision | Chosen | Rejected, and why |
|---|---|---|
| Shape | Local service + browser | Electron/Tauri: packaging work with no demo value; can wrap this later. Cloud: private code would leave the machine |
| Language | TypeScript throughout (**now** plus one Python script that reads Python code, and a small Mac window in `desktop/`) | Python: the approval-capable paths and the graph parser are all best in TypeScript |
| Storage | `node:sqlite` with FTS5 | Graph database: our traversals are 1–3 hops on small repos. Postgres: extra setup for judges |
| Live updates | Server-sent events + POST | WebSockets: need a dependency, and we don't need two-way streaming |
| Graph source | `ts-morph` (real TypeScript compiler); **now** also Python, parsed by your own `python3` | Tree-sitter: more languages, but it cannot resolve which `total()` a call means |
| Agent tools | One Orvyn MCP server for all providers | Per-provider tools: Codex's version is experimental, and it doubles the work |
| Canvas | `@xyflow/react` | Custom canvas: work that already exists |
| Orchestration | Our own small scheduler | LangGraph and similar: the agents already have loops; we need queues and gates |

Dependencies: `@anthropic-ai/claude-agent-sdk` and its peers (`zod`, `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`), `ts-morph`, `react`, `react-dom`, `@xyflow/react`, `@dagrejs/dagre`, `vite`, `typescript`. **Now** also `d3-force`, `lucide-react`, `react-markdown`, `remark-gfm` and a bundled font. The service uses Node's own HTTP server, SQLite, test runner and TypeScript support.

### Rules that keep it simple and safe

1. **Models propose, code disposes.** Agents plan, write and review. Ordinary code schedules, merges, tests and enforces limits.
2. **Agents never run Git writes.** They edit files and call `submit_change`; Orvyn commits. This also avoids a worktree's Git data living outside the agent's sandbox.
3. **Every writing agent gets its own worktree.** The user's checkout is never touched.
4. **Nothing lands on the user's branch.** Work lands on `orvyn/integration`. Moving it to `main` is the user's action.
5. **Messages arrive between turns.** A busy agent's messages queue and are delivered together as its next turn. No injection mid-thought. (**Now** one exception: a warning that two agents' edits overlap also comes with the answer of `check_change` or `submit_change`.)
6. **Asking never blocks.** An agent asks, ends its turn, and wakes when the answer arrives, so two agents can't deadlock.
7. **After a restart, nothing replays.** Running agents become `disconnected`, open approvals become `expired`, and the user chooses what to resume.

### Repository layout

```
src/server/   main, db, events, policy, orchestrator, mcp, graph, context, integrator
src/server/adapters/   claude, codex
src/shared/   types used by both sides
src/web/      canvas, inspector, inbox, graph view, queue strip
test/         unit and integration tests
demo/shop/    seeded demo repository
bench/        benchmark tasks and runner
```

**Now:** there is no `events`, `policy`, `orchestrator` or `integrator` file. That work is in `engine.ts`, `plans.ts`, `queue.ts`, `reviews.ts` and others. There are also `desktop/` (the Mac window) and `spikes/`.

## 4. Contracts

### Provider adapter

The planned shape. **Now** `capabilities()` is `check()`, adapters also have `limits()` and `ask()`, and there are a few more events; see `src/server/adapters/adapter.ts`.

```ts
type Capability = 'interrupt' | 'resume' | 'approvals' | 'usage' | 'quota' | 'subagents';

interface Adapter {
  provider: 'claude' | 'codex';
  capabilities(): Promise<{ has: Set<Capability>; models: string[]; problem?: string }>;
  open(o: {
    cwd: string; model?: string; instructions: string; access: 'read' | 'write';
    mcpUrl: string; mcpToken: string; resumeId?: string;
    onEvent(e: AgentEvent): void;
    onApproval(a: ApprovalRequest): Promise<{ allow: boolean; note?: string }>;
  }): Promise<Session>;
}
interface Session { providerId: string; send(text: string): Promise<void>; interrupt(): Promise<void>; close(): void }

type AgentEvent =
  | { type: 'turn_started' } | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; summary: string; state: 'started' | 'ok' | 'failed' }
  | { type: 'usage'; input: number; cached: number; output: number; costEstimate?: number }
  | { type: 'turn_ended'; outcome: 'completed' | 'interrupted' | 'failed'; error?: string }
  | { type: 'closed'; reason: string };
```

### Agent status

`queued → running ⇄ waiting (approval, reply or budget) → completed`

Also `blocked`, `failed`, `canceled`, `disconnected`; `src/server/status.ts` lists the allowed moves. (`proposed` was planned as a status; **now** a planned task is not an agent yet.) Only the event log changes status; the UI never sets it directly.

### Tools agents receive from Orvyn

| Tool | Who may use it | Effect |
|---|---|---|
| `get_context`, `query_graph`, `get_impact` | Everyone | Read the graph, with source locations and revision |
| `send_message` | Everyone, inside the project | Queue a message; `kind` is note, request, response or contract |
| `record_note` | Everyone | Save a decision or finding, marked as agent-written |
| `report_blocker` | Everyone (planned: workers) | Task becomes blocked; its lead is told |
| `propose_plan` | Managers, leads | Create a plan for the user to approve. Starts nothing |
| `check_change` | Writers (added later) | Say what the unsubmitted edits could break, with lines and tests |
| `submit_change` | Writers | Commit the worktree and enter review |
| `submit_review` | Reviewers | Approve, or request changes with file and line references |

The service looks up the caller from its token and checks the role's allowed tools on every call. Tool arguments can never say who the caller is.

### Data model

| Table | Key contents |
|---|---|
| `projects` | repository path, target branch, setup and check commands, limits |
| `roles` | name, version, instructions, provider, model, access, allowed tools, triggers, limits |
| `agents` | role version, task, provider session id, status, worktree, canvas position |
| `plans` | project; goal, risks and state; its tasks with acceptance criteria, file scope, dependencies, role version, agent and state, saved as one record |
| `messages` | sender, receiver, task, reply-to, kind, body, delivered time |
| `approvals` | agent, exact action, state, decision, decided time |
| `events` | ordered id, type, agent, task, payload |
| `trigger_runs` | unique (trigger, event), so a replay can't fire twice |
| `changes`, `checks` | base and head commits, review state, queue state, command, result, output |
| `notes` | body, author, revision, source references |
| `graph_files`, `graph_nodes`, `graph_edges` | file hash; symbol, kind, signature, location; edge kind and certainty |
| `context_packs` | task, revision, included items with reasons, size |

This is the planned model. **Now** `projects` holds no limits, and there are more tables, such as `roles`, `reviews`, `validations`, `impacts`, `alerts`, `overlaps` and `coverage`.

### Graph

- **Nodes:** file, function, class, interface, type, exported constant, test. Folders provide grouping.
- **Edges:** imports, calls, uses (reads a value or passes a function on), uses-type, extends/implements, tests. **Now** also `requests` and `listens`, matched by route or event name and marked as such, and links you add in `.orvyn/links.json`.
- **Certainty:** `resolved` by the compiler (or by the Python reader), or `unresolved` (dynamic import, `any`). Unresolved links are shown, never guessed.
- **Revisions:** the stored graph always describes `orvyn/integration`. A worker's changes are compared as a temporary overlay and never saved into it.
- **Updating:** re-extract changed files **and every file that imports them, directly or through others**, because their links may now point elsewhere. **Now** that holds for TypeScript and JavaScript; all Python files are read again when one changes.
- **Summaries:** signature and doc comment. Model-written summaries are P2 and would be labelled as inferred.
- **Speed [ran]:** a real 166-file app is read in about 1 s and a 2,365-file repository in 11 to 15 s, in a worker thread. Bringing the graph up to date takes 14 ms when nothing changed.

### Context pack

Search task words and scoped files → take the best matching symbols → add direct callers, callees and tests → add project rules, active overlapping tasks and decisions (**now** rules and notes; overlapping tasks are not in the pack) → trim to a budget (default 4,000 tokens, estimated). Each item records why it was included. The agent can always read the source.

### Merge queue

```
submitted (and reviewed) → validating → awaiting approval → landed
                                └─────→ blocked → (agent revises) → submitted
```

For each change, one at a time:

1. Reset Orvyn's private integration worktree to the target commit.
2. Merge the change. A text conflict blocks it.
3. Compare changed symbols with the graph to find affected code, tests and active tasks.
4. Run type checking, then affected tests, then the full suite. Failures already present on the target are reported separately.
5. On failure, block and send the exact evidence to the responsible agent.
6. On success, ask the user. Then move the target only if it still points where validation started; otherwise start again.

**Now** step 3 runs beside the queue, and step 4 is your one check command (type checking happens only if it does that). Unless that command is known to take under 10 seconds, the affected tests run first where Orvyn can pick them safely; that run can only block. When the combined check fails, the landed code and the change are each tested alone. The evidence goes to the agent by itself at most twice.

## 5. Interface

**Direction: a dispatch desk, not a dashboard.** Dense, quiet, readable from a distance in a video.

This was the planned design. **Now**, after a redesign, the menu has pages such as Canvas, Sessions, Tasks, Knowledge graph, Integration queue and Approvals; pages and providers have their own colors; the font is Host Grotesk; there are soft gradients; and lines are green for a team, blue for messages, orange for a review and amber for an overlap. State still has a text label.

```
┌────┬───────────────────────────────────────────┬──────────────────┐
│rail│ project ▾   3 running   1 needs you       │ Inspector        │
│    ├───────────────────────────────────────────┤ Activity · Task  │
│Work│                                           │ Context · Diff   │
│Graph      canvas: agents, hierarchy, links     │                  │
│Roles                                           │ message box      │
│Log │                                           │                  │
│    ├───────────────────────────────────────────┴──────────────────┤
│    │ Merge line:  #4 checking ─ #5 blocked ─ #6 in review → branch │
└────┴──────────────────────────────────────────────────────────────┘
```

- **The merge line is Orvyn's signature element.** It's always visible (**now** on the Integration queue page, with a summary strip on the canvas): changes travel along it to the branch, and a blocked one visibly stops the line.
- **Nodes are compact cards:** role, provider and model, task, one line of current activity, status. No terminals on the canvas.
- **Links mean something:** solid for delegation, dashed for messages, double for review. A link only appears when that relationship exists, and drawing one never grants permission.
- **"Needs you"** opens the inbox: who, what exact command, where, and why.
- **Colour is for state only:** running, needs you, blocked, landed. State always has a text label too.
- **Type:** system sans for the interface, monospace only for code, paths and commands.
- Avoid gradients, glow, sparkles, chat-bubble styling and rows of statistic cards.

| State | What the user sees |
|---|---|
| Empty | One action: open a repository |
| Indexing | File count and current file; the canvas is already usable |
| Provider problem | The exact cause and fix, such as "Claude Code is signed out. Run `claude auth login`" |
| Waiting | The node says what it's waiting for and links to it |
| Disconnected | History kept. "Resume session" only if the provider supports it, otherwise "Start new session" |
| Blocked merge | Failing check, affected symbols, responsible agent |
| Unsupported | "Not reported by Claude Code", never a zero |

Keyboard: arrows move between nodes, Enter opens, Escape returns to the canvas, `A` opens the inbox. Approve and deny are ordinary focusable buttons.

## 6. Security and privacy

| Risk | Control |
|---|---|
| A website calls the local service | Bind to 127.0.0.1, check Host and Origin, require a per-launch session token |
| An agent impersonates another | Random token per agent, stored hashed, cancelled when the agent stops |
| A child exceeds its parent | Planned: the overlap of its role and its parent's. **Now** access comes only from the role version you approved, so a read-only manager can still have writers |
| Prompt injection from code, messages or tool output | Such text is passed as labelled data. It can't change roles, permissions, approvals or the queue, because those live in code |
| Writes outside the worktree | File edits: resolve the real path and refuse anything outside, for both providers. Shell commands go to the inbox. When planned, a command you allowed ran with your full access for both providers [ran]. **Now** Claude's commands run in Claude Code's sandbox, which stops writes outside the worktree [ran on macOS]. Codex 0.164 runs a command again without its sandbox if that blocks it [ran]. Every command is still asked about |
| Runaway spending | Limits: 2 review rounds, 6 messages in a row between agents, 200 steps per turn. Reaching the last one pauses the agent until you write to it. **Now** also at most 8 tasks in a plan, a stop for agents going in circles, and token budgets you can set (off by default; a turn can overshoot). A planned depth limit of 2 is not enforced; each plan needs your approval |
| Secrets | Respect `.gitignore`; skip `.env*`, keys and build output; redact common key patterns in logs |
| Lost work | Never touch the user's checkout or force-push. Keep worktrees with unlanded changes |

Check commands come from project settings the user confirms, never from an agent. Those checks still run code that agents wrote, on this machine, so the README will say to use Orvyn on repositories you trust. Code goes only to the providers the user already uses. Orvyn has no telemetry.

## 7. Testing

- **Unit** (`node --test`): status changes, permission overlap, trigger deduplication, message delivery, context trimming, graph extraction, impact, queue states.
- **Fake adapter:** scripted disconnects, duplicate events, failures and cancellation. Clearly separate from real-provider tests.
- **Git tests in temporary repositories:** clean merge, text conflict, combined-state failure, failure already on target, target moved, dirty user checkout, crash during validation.
- **Live smoke test** (`npm run test:live`): one short real task per provider, on small models at low effort. Run only the checks a change affects, and all of them when an adapter changed. Use `ORVYN_CHEAP=1` for every live run of the app.
- **Setup test:** clone to a new folder and follow the README exactly.

## 8. Benchmark

**Question:** does managed context reduce repeated exploration *at the same task quality*?

- 3 tasks on a fixed version of Orvyn's own code, 2 arms (plain agent, Orvyn context), 3 repeats: 18 runs. (First planned on `demo/shop`, but its four small files fit into one context pack, so nothing could be measured there.) Same commit, model, effort and hidden acceptance tests.
- Alternate the arms to spread out caching and load effects. Disable the user's personal MCP servers and settings in both arms.
- Record: tests passed, input, cached and output tokens, wall time, files read, plus indexing time and context-pack size as overhead.
- Separately, impact accuracy on a fixture with known dependencies: correct, missed and wrong.
- Publish every run, including failures, and say that three repeats is a small sample. If Orvyn doesn't win, we show that and lead with the merge gate.

## 9. Demo (three minutes)

**Repository:** `demo/shop`, a small TypeScript store with cart, pricing, checkout and invoices.

**Request (planned):** "Support multiple currencies, and add discount codes at checkout." **Now** the pair in `demo/patches` is: `cartTotal()` returns whole cents, and a new `shippingCost()` treats it as dollars.

Planned script:

- Worker A changes `calculateTotal()` from a plain number to a money object.
- Worker B adds discounts that treat `calculateTotal()` as a number.
- Each passes alone. Git merges them without a conflict. Together they fail.

| Time | Shown |
|---|---|
| 0:00–0:25 | The problem: a clean Git merge that breaks the build |
| 0:25–0:55 | Open the project, the graph, ask the manager |
| 0:55–1:35 | Approve the plan; Claude and Codex work; one reviews the other's diff |
| 1:35–2:20 | The merge line stops, affected code lights up, the agent fixes it, the change lands |
| 2:20–2:50 | Benchmark results with sample size and limits |
| 2:50–3:00 | Close |

Agents vary between runs, and an alerted worker may fix the problem before the queue sees it. So we also keep two **recorded patches** that go through the same real queue, labelled as seeded if used. Sped-up footage is labelled.

### Submission checklist

- [ ] Eligibility confirmed and teammates added on Devpost
- [x] Video length, repository and judging requirements read from Devpost
- [ ] Track selected in the "Sponsor / Special Prizes" dropdown
- [ ] Video is 3 minutes or less, embedding on
- [x] Public repository with licence, README, architecture diagram and known limits
- [ ] AI tools (Claude Code, Codex) and all libraries listed in the description
- [x] Fresh-clone setup tested
- [ ] No secrets or personal paths in the repository or video
- [ ] Every number in the video traceable to a file in `bench/results`
- [ ] Submitted, and confirmed on Devpost

Sponsor prizes (Deployxa, Agentboxd, OpenDesign) don't fit a local tool. Skip them.

## 10. Risks

| Risk | Response | Decide by |
|---|---|---|
| Claude login expires again | Provider check at startup shows the fix. Fallback: API key | Phase 1 |
| Experimental Codex protocol changes | Planned: pin the version, commit generated types. **Now** the types are not committed; the version is noted and the live test catches changes | Phase 1 |
| Usage limits run out during development or the demo | Fake adapter for most work, smaller models for tests | Ongoing |
| Agents don't follow the Orvyn workflow | Check submissions in code; one reminder, then mark blocked | Phase 2 |
| Live demo varies | Recorded patches, several takes | Phase 5 |
| Too many features | Cut order in PHASES.md | End of each phase |

## 11. Decisions

### Going with the recommendations unless you object

| # | Question | Recommendation |
|---|---|---|
| 1 | Local service with a browser UI, all TypeScript? | Yes |
| 2 | Lead the pitch with the merge gate rather than the canvas? | Yes; canvases already exist |
| 3 | How does Claude authenticate? | Your own signed-in Claude Code on this machine; document API keys for others |
| 4 | TypeScript repositories only for the first release? | Yes, when planned. **Now** JavaScript and Python too |
| 5 | Work lands on `orvyn/integration`, never directly on `main`? | Yes |
| 6 | Licence? | MIT |

### Already assumed

- macOS is the tested platform. Linux probably works but won't be claimed.
- One user, one machine, one active project at a time.
- The manager proposes and code schedules. Agents can't start other agents without an approved plan.

### Still unknown

- Whether you meet the student requirement, and whether you have teammates.
- How Claude subscriptions meter Agent SDK use. The pages I read don't say.

## Sources

[GenHacks rules](https://genhacks-open.devpost.com/rules) · [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) · [Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript) · [Agent SDK approvals](https://code.claude.com/docs/en/agent-sdk/user-input) · [Agent SDK sessions](https://code.claude.com/docs/en/agent-sdk/sessions) · [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Codex app-server](https://developers.openai.com/codex/app-server) · [Codex SDK](https://developers.openai.com/codex/sdk) · [Codex auth](https://developers.openai.com/codex/auth) · [Morphy](https://www.appmorphy.com/) · [Morphy comparison](https://www.appmorphy.com/blog/best-tools-run-multiple-ai-coding-agents) · [Conductor](https://www.conductor.build/) · [GitNexus](https://github.com/abhigyanpatwari/GitNexus) · [Codebase-Memory paper](https://arxiv.org/abs/2603.27277) · [Foremerge](https://github.com/naw103/foremerge) · [Foremerge benchmark](https://github.com/naw103/foremerge/blob/main/docs/benchmark-results.md) · [Foremerge protocol](https://github.com/naw103/foremerge/blob/main/docs/protocol.md) · [GitHub merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)

Codex message shapes come from `codex app-server generate-ts`, version 0.164.0.
