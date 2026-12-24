# Orvyn: phase cards

Read with [PLAN.md](PLAN.md), which holds the architecture, contracts and evidence.

## Order

Phase numbers match the original spec. The build order doesn't: the merge queue moves forward so a complete, plain version of the product exists early.

```
0 Feasibility
└─ 1 Sessions, canvas, approvals, worktrees
   ├─ 2 Roles, messages, review ──────┐
   ├─ 5A Merge queue ─────────────────┼─ CHECKPOINT: thin slice works
   └─ 4 Graph and context ────────────┤
                                      ├─ 3 Manager, plans, delegation
                                      └─ 5B Impact and alerts
                                           └─ 6 Command center (optional parts)
                                                └─ 7 Benchmark, hardening, submission
```

2, 4 and 5A touch different files, so they can be built side by side once Phase 1 is done.

| Phase | Tier |
|---|---|
| 0 Feasibility | P0 |
| 1 Sessions and canvas | P0 |
| 2 Roles, messages, review | P0 |
| 5A Merge queue | P0 |
| 4 Graph and context | P0 |
| 3 Manager and plans | P0 |
| 5B Impact and alerts | P0/P1 |
| 6 Command center | P1/P2 |
| 7 Benchmark and submission | P0 |

Each phase takes as long as it takes. Move on when its acceptance list passes, not before.

### If scope has to shrink, cut in this order

1. All of Phase 6 except the usage panel
2. Architecture debate
3. Custom event triggers beyond "change submitted → review"
4. Live file watching (update the graph on landing only)
5. Role editor screen (keep roles as editable JSON)
6. Benchmark repeats (3 to 2, stated openly)

**Never cut:** worktree isolation, the approval inbox, combined-state checks, real providers, honest status.

---

## Phase 0: Feasibility (done)

**Purpose:** prove the risky parts before building on them.

| Check | Result |
|---|---|
| Codex: stream, approve, decline, interrupt, resume, usage, limits | Passed, live |
| Claude: stream, approve, decline, interrupt, resume, usage | Passed, live |
| Both call an Orvyn tool and are identified by their token | Passed, live |
| Neither can reach your personal tool servers or connected apps | Passed, live |
| TypeScript call graph, one-file re-extract, find callers | Passed on a 300-file fixture |
| SQLite full-text search, running TypeScript directly in Node | Passed |
| Two changes merge cleanly but fail together | Passed: each type-checks alone, Git merges cleanly, the combined version fails to type-check |

**Rerun:** `npm test` (offline), `npm run spike:codex` and `npm run spike:claude` (live, uses your plan limits).

**Not covered then:** Claude plan limits and native subagents. **Since:** Claude's limits are read through an experimental call (Phase 6), and Orvyn's Claude agents run with native subagents turned off. Codex's are still untested.

---

## Phase 1: Sessions, canvas, approvals and worktrees (done)

**Purpose:** run real agents from two providers, safely, and see the truth about them.

**User stories**
- I open a repository and start a Claude agent and a Codex agent on different tasks.
- I see what each is doing, answer its approval requests, and stop it.
- I close Orvyn, reopen it, and find my canvas intact.

**In scope:** project setup, both adapters, a fake adapter, event log, live updates, canvas, inspector, inbox, worktrees, restart handling.
**Out of scope:** agents talking to each other, roles, graph, merging.
**Needs:** Phase 0.

**Approach:** build the service against the fake adapter first, then plug in the real ones. The event log comes before the UI, so the screen can only show things that happened.

**Tasks**
- [x] Package, strict TypeScript, Vite UI, one `npm start`
- [x] Database, event log, status rules
- [x] Local HTTP: session token, Host and Origin checks, SSE that resumes from the last event id
- [x] Fake adapter, then Codex, then Claude
- [x] Provider check with the exact fix shown; models from the provider's own list
- [x] Worktrees: create on first write task, run the setup command, keep if unlanded
- [x] Approval inbox, tied to one exact action
- [x] Claude write guard: real path must be inside the worktree
- [x] Canvas: add, move, select, zoom, saved positions
- [x] Inspector: activity, message box, interrupt, stop, diff
- [x] Startup: running → `disconnected`, open approvals → `expired`

**Tests**
- Every allowed and forbidden status change
- A decision can't apply to a different or expired request
- Requests with a bad token, Host or Origin are refused
- Paths using `..` or symlinks can't escape the worktree
- Killing the service mid-turn and restarting replays nothing
- Live: one approve and one decline per provider

**Accept when**
- [x] Claude and Codex work at the same time in one repository, in separate worktrees
- [x] Your own checkout is unchanged, even if it had uncommitted edits
- [x] A declined command doesn't run
- [x] After a restart, nodes keep their identity and a resumed session remembers its history

**Learned:** a command you allow runs with your full access for both providers, so the request says that. Codex asks before most shell commands, even ones that only read. An allowed list per project would cut that down.

**Risks:** the providers differ in small ways. Keep their quirks inside the adapters.
**Fallback:** if an adapter can't do something, the UI says so and hides the control.

---

## Phase 2: Roles, messages and cross-model review (done)

**Purpose:** agents with real job descriptions that can talk across providers and review each other.

**User stories**
- I create a "Security Reviewer" role that can read but not edit.
- A Codex worker tells a Claude worker about an interface it changed.
- When a change is submitted, the other provider reviews the actual diff.

**In scope:** roles and templates, Orvyn's MCP server, messages, one event trigger, peer review with revisions.
**Out of scope:** debate, competing implementations, a visual trigger builder.
**Needs:** Phase 1.

**Approach:** a role is data, not code. All eight templates use the same runtime. Review is a normal task whose input is the diff.

**Tasks**
- [x] Role storage with versions; a running agent keeps the version it started with
- [x] Templates: Project Manager, Feature Lead, Git Manager, Architect, QA Manager, Context Manager, Security Reviewer, Documentation Manager; plus a general Worker and Reviewer
- [x] Role editor: create, duplicate, edit
- [x] MCP endpoint with per-agent tokens and per-role tools
- [x] Message queue: deliver between turns, combine, link replies, time out
- [x] `submit_change`: commit, record base and head
- [x] Trigger: change submitted → review by a different provider
- [x] Review findings with file and line; send back; stop after two rounds and ask the user
- [x] Message and review links on the canvas

**Tests**
- A read-only role can't submit a change, whatever it claims
- The same event delivered twice starts one review
- Two agents messaging each other hit the limit and stop
- A message to a busy agent arrives after its turn, once
- A review of an outdated commit is rejected

**Accept when**
- [x] A custom role runs by hand and from a real event
- [x] Claude and Codex exchange a task message, visible in full
- [x] A review cites real lines, the author revises, and the reviewer checks again

**Learned**
- With the unit of `cartTotal()` in play, a Claude reviewer found by itself that a Codex change relied on code that had not landed. Review catches part of what the merge line catches, earlier.
- A review can ask for something you forbade. The author then reports a blocker instead of choosing, and you decide.
- Reviewers ask to run commands even when the diff is in front of them. The request now holds the whole diff with line numbers and says that no command is needed; a declined one no longer ends the review.
- Models miscount lines in a raw diff, so every line is numbered and every finding is checked against it.
- Counting steps from the last thing you said stops loops of any shape, not only between two agents.
- Codex still sees the skills in your `~/.agents` folder. It has to ask before it reads one.

**Risks:** an agent finishes without submitting. Remind it once, then mark the task blocked.
**Fallback:** not needed. Both providers use Orvyn's tools. If one cannot reach them, the agent stops and says so.

---

## Phase 5A: Merge queue (done)

**Purpose:** the only way work lands, and it tests the combined result.

**User stories**
- Two agents finish. Their changes are tested together before anything lands.
- When something is blocked, I see exactly why.

**In scope:** serial queue, private integration worktree, checks, blocking, approval, landing, audit trail, demo repository.
**Out of scope:** graph-based impact (5B), pull requests, pushing, parallel validation.
**Needs:** Phase 1. Works on manually submitted changes, so it doesn't wait for Phase 2.

**Approach:** plain Git commands and exit codes. No model decides whether something may land.

**Tasks**
- [x] Build `demo/shop` with tests, plus the two recorded patches that break each other
- [x] Queue states and a single queue worker
- [x] Merge, check, land only if the target hasn't moved
- [x] Record failures already on the target once per commit. Only passes are remembered; when a combined check fails, the target is tested, and again next time if it failed
- [x] Blocked: send command, output and files to the responsible agent
- [x] Approval before landing
- [x] Merge line at the bottom of the workspace; detail view with diff and evidence. Since the redesign it is on the Integration queue page
- [x] Cancel, and recovery after a crash

**Tests:** in temporary repositories: clean, text conflict, combined failure, existing failure, moved target, dirty user checkout, crash in the middle, cancel.

**Accept when**
- [x] The two patches pass alone, merge without conflict, and are **blocked together**
- [x] A corrected version passes and lands on `orvyn/integration` after approval
- [x] `main` and your checkout are untouched throughout

**Learned**
- The demo pair passes even a type checker: `cartTotal()` returns a number either way, only its meaning changes from dollars to cents. Real Claude and Codex agents produced the same clash from two ordinary tasks, and Codex fixed it from the evidence.
- To repair a change, the agent needs the landed code. Orvyn merges it into the agent's worktree between turns. A text conflict arrives as markers, and work that still has markers can't be submitted.
- The line holds while a change waits for you, because the next one must be tested on top of it.
- After two blocked rounds the evidence is no longer sent by itself. You decide.

**Risks:** slow checks make the queue feel stuck. Show the current command and elapsed time; keep the demo suite under 10 seconds.
**Fallback:** if automatic repair is unreliable, the user sends the evidence to the agent with one click.

### Checkpoint: thin slice (passed)

After phases 1, 2 and 5A, this must work live without help: *two providers, two worktrees, one review, one blocked merge, one landed fix.* If it doesn't, stop adding features and fix it.

**What happened live**
- Claude 1 changed `cartTotal()` to cents. Codex 2 found a half-cent case, Claude 1 fixed it, and it landed.
- Codex 1 built shipping in dollars. Its tests passed and Claude 2 approved it, but the merge line blocked it against the landed code. Codex 1 repaired it from the evidence and submitted again by itself.
- The repair passed every test, and Claude 2 still found mixed units in it. The next version landed. Tests and reviews each caught something the other missed.
- The user's part was allowing commands and pressing **Land it** twice.
- Agents see each other's tasks, so Codex 1 first wrote for cents before that code had landed. That makes the clash in the demo less predictable. The two patches in `demo/patches` always produce it.

---

## Phase 4: Graph and context (done)

**Purpose:** a shared, accurate map of the code, so agents don't rediscover it each time.

**User stories**
- I search for a function and see what calls it, what tests it and where it lives.
- A new agent starts with the few pieces of code that matter, and I can see what it was given and why.

**In scope:** TypeScript extraction, storage, search, graph view, context packs, notes, incremental updates.
**Out of scope:** other languages, model-written summaries, runtime tracing. JavaScript and Python were added later, and in 5B a record of which tests run which function.
**Needs:** Phase 1. Connecting it to agents needs Phase 2's MCP server.

**Approach:** the TypeScript compiler decides relationships. Models never add edges. Since then Python is read by `python.py`, routes and events are matched by name and marked, and you can add or remove links in `.orvyn/links.json`.

**Tasks**
- [x] Extract nodes and edges; mark unresolved ones
- [x] Store with revision and file hash; full-text search
- [x] Update changed files plus everything that imports them, directly or not; handle deletes and renames
- [x] Full rebuild command
- [x] Skip ignored files, secrets, generated code and dependencies
- [x] `query_graph`, `get_context`, `record_note` as plain functions
- [x] Offer those three to agents through Phase 2's MCP server
- [x] Context pack with budget and reasons; shown in the inspector
- [x] Graph view: folders first, expand to symbols, search, filter, details with source location

**Tests**
- Fixture with known edges, including re-exports, aliases, overloads and a dynamic import
- Incremental result **equals** a full rebuild after edit, add, delete and rename
- A pack never exceeds its budget and always includes scoped files
- An unlanded change never appears in the stored graph

**Accept when**
- [x] `demo/shop` is indexed, with every node opening the right file and line
- [x] Adding and removing a call updates only the affected area, correctly
- [x] A real agent receives a pack and completes its task

**Learned**
- Reading only direct importers again is not enough. A re-export or an inferred type carries a change through a file whose own text stays the same, so importers of importers are read too. Files whose imports now lead elsewhere are included, which covers adds, deletes, renames and changed path aliases. 40 random edits give the same graph as a full rebuild each time.
- Without installed packages, everything from a package looks like `any`. The extractor traces where a value came from, so only gaps in this repository count as unresolved: 68 in a 166-file app, and the ones looked at were real `any`.
- One extra link was needed: `uses`, for reading a constant or passing a function on. Without it constants have no users.
- An import with a fixed path, `import('./x.ts')`, is resolved by the compiler and shown so. One with a computed path is unresolved.
- Measured on a busy laptop: 166 files in 0.7 to 1.1 s, 2,365 files in 11 to 15 s, one leaf file in the large one about 2 s, nothing changed 14 ms. Reading runs in a worker with its own database file, `graph.db`, so it cannot lock the service's data. During the last measured rebuild status requests took 1.4 ms, 10 ms at worst. An earlier run, before a small storage fix and with the machine busy, had one pause of 1.3 s that was not explained.
- A real Claude agent got 646 tokens of context, opened only the three files that mattered and finished. The first pack showed that `$5` in a task matched a price in the catalog, so numbers are no longer search words.

**Risks:** large graphs are unreadable. Show folders by default and cap visible nodes.
**Fallback:** if the visual graph runs late, ship search and the details panel. Agents only need the query tools.

---

## Phase 3: Manager, plans and delegation (done)

**Purpose:** go from a conversation to a coordinated team, with one clear approval.

**User stories**
- I discuss a feature without any code changing.
- I get a plan with tasks, dependencies and tests, change it, and approve it.
- I watch the team form and hear back when it's done.

**In scope:** manager chat, structured plans, approval, scheduling, hierarchy, progress summaries, cancellation.
**Out of scope:** agents starting agents on their own, debate.
**Needs:** Phases 2, 4 and 5A.

**Approach:** the manager is a read-only role with graph tools and `propose_plan`. After approval, **ordinary code** creates agents and starts tasks in dependency order. This is easier to test than letting a model run the schedule, and makes limits real. The Feature Lead uses the same tool to refine one task; its refinement needs approval too.

**Tasks**
- [x] Manager conversation that survives restarts
- [x] Plan format: goal, tasks, roles, dependencies, file scope, acceptance criteria, tests, risks
- [x] Reject plans with cycles, unknown roles or too many tasks; return the reason to the manager
- [x] Plan review: edit, ask for changes, approve
- [x] Scheduler: dependencies, concurrency, reuse of idle agents
- [x] Warn when parallel tasks share files. Since then also when they touch connected code, with one click to put them in order
- [x] Children report to their parent automatically
- [x] Cancel a parent: stop its children, keep finished work, say which is which
- [x] Failure: retry once, then blocked, with reassign offered
- [x] Hierarchy on the canvas: collapse and expand a team; planned agents look different from running ones

**Tests**
- Nothing starts before approval
- Cycles and excess tasks are refused
- A child's access comes only from the role version you approved; a plan can't widen it (a manager is read-only, so "no more than its parent" would leave it without writers)
- Canceling a parent leaves no running child
- A failed dependency holds back what depends on it

**Accept when**
- [x] A chat request becomes an approved plan and at least two real agents, under a visible parent
- [x] A finished child updates its parent with no copying by you
- [x] Discussion alone never changes a file

**Risks:** weak plans. Give the manager graph context and a good example, and let the user edit directly.
**Fallback:** write a plan by hand in the same screen. Everything after approval is identical.

**Built.** Tested offline with scripted agents. One live run on Haiku and GPT-6-Luna: a manager turned a chat into two tasks, Claude and Codex did one each at the same time, both landed, and the manager summed up after one extra turn. Not tried live: canceling, retries, reassigning, a Feature Lead's own plan, and plans together with automatic review (tried live later, see Phase 6).

---

## Phase 5B: Impact and alerts

**Purpose:** connect the graph to the queue. This is what makes Orvyn different.

**User stories**
- Before a change lands, I see what it could affect.
- An agent hears that code it relies on has changed.

**In scope:** changed-symbol detection, reverse dependencies, test selection, alerts, graph refresh on landing.
**Out of scope:** claims of complete accuracy, runtime analysis.
**Needs:** Phases 4 and 5A.

**Tasks**
- [x] Compare symbols before and after: signature changed, body changed, added, removed
- [x] Walk dependents: direct, indirect (up to 3 steps), uncertain
- [x] Run affected tests first, then always the full suite. First left undone, since the check command can be anything. Now done where it is safe: `node --test`, `vitest run`, `jest` or `pytest` without shell operators, unless the check is known to take under 10 seconds. An early failure blocks; nothing lands before the full command passes
- [x] Match affected code to active tasks through their scope and context packs
- [x] Alert those agents: what changed, old and new signature, where
- [x] After landing: update the graph, mark older context packs stale
- [x] Highlight the affected area in the graph and on the merge line
- [x] Added later: warn two agents and you while their unlanded edits overlap
- [x] Added later: `check_change`, so an agent sees what its edits could break before it submits
- [x] Added later: while two agents overlap, test their unlanded work together and tell both and you what breaks, before either hands in
- [x] Added later: `state_assumption`, one tiny test of what an agent needs from code another is changing, for breaks that no test covers. Proven with scripted agents; that real models write useful ones is not
- [x] Added later: export a blocked change, its evidence and its fix as one HTML file
- [x] Added later: sort a change's diff by risk and fold the routine lines

**Tests**
- Fixture with known answers, reporting correct, missed and wrong
- A body-only change isn't reported as an interface change
- An alert is sent once per change per agent
- The full suite still runs when nothing appears affected

**Accept when**
- [x] Changing `calculateTotal()` marks its real callers and tests
- [x] The worker relying on it is alerted automatically
- [x] The blocked merge shows predicted impact beside the actual failure
- [x] After the fix lands, the graph matches the new commit

**Risks:** too many alerts. Alert only on signature changes or removals by default.
**Fallback:** if test selection is unreliable, run everything. Impact becomes explanatory only.

**Built.** A changed description counts like a changed signature, since the types can fit while the meaning moved, such as dollars to cents. Code changed only inside a function alerts nobody. The fixture gives 10 correct, 0 missed, 0 wrong. That is small, hand-written code, not a claim about real projects.

One live run on Haiku and GPT-6-Luna: Claude's cents change landed while Codex was working. Codex was alerted after its turn, got the landed code, checked its work again, and its change passed. Codex had already guessed cents before the alert, so this run shows that the alert arrives, not that it saved the work. The blocked merge was checked on screen with scripted agents.

Also fixed: stopping a background read while it loaded could take the whole service down, for example when switching projects.

**Known limits**
- A changed return type that is only inferred counts as a change inside the function, so it alerts nobody.
- Only when an agent's unlanded code cannot be read is it searched for names as text, where a common name can match by chance.
- A change nobody described, with the same signature, alerts nobody. The full suite is what catches it.

---

## Phase 6: Command center

**Purpose:** useful extras, taken in this order and only while the core is stable.

**Needs:** the full demo path working twice in a row.

**Demo path, tried live five times** on Haiku and GPT-6-Luna, from a goal to landed changes, with automatic review on. In each run the plan was edited by hand before approval so that both tasks ran at once: given both tasks, the manager orders them and prevents the conflict.
- Run 1: worked. One change was blocked by the other, fixed by its agent, reviewed and landed.
- Run 2: got stuck. An agent waited for code to land and was not woken when it did. Fixed.
- Run 3, with the fixes: worked, without detours.
- Runs 4 and 5, with everything in Phase 6 merged: both worked, one after the other. Each time one change was blocked, its agent fixed it, and the combined code passed its tests.

| Order | Feature | Accept when |
|---|---|---|
| 1 | **Usage panel:** tokens per agent, Codex limits and reset time | Every number shows its source and time; missing data says so |
| 2 | **Activity log:** filter by agent, task and type | Finds a past approval and its result |
| 3 | **Notifications** for approvals, blocks and landings | One per event; clicking opens the item |
| 4 | **GitHub status**, read-only through the user's `gh` | Matches GitHub, or says it's unavailable |
| 5 | **MCP registry:** add one server by hand, grant it per role | A real tool call works. Existing configs are never imported silently |
| 6 | **Architecture debate:** two proposals, one critique each, you decide | Ends within its limit |
| 7 | **Command palette** and saved teams | Every action also exists elsewhere |

**Built:** 1 to 5, and of 7 a Ctrl/Cmd+K search over pages, agents, plans and changes. Not built: 6 and saved teams. Tried live: the limits of both providers, and an outside tool with one Claude and one Codex agent. Each call asked first, a declined call did not run, and a server that could not start was skipped and named. Claude's come from a call its SDK marks as experimental.

**Known limits**
- Notifications need Orvyn open in a tab, and a plan waiting for approval sends none.
- GitHub status knows github.com only. Real pull requests were not tried, only a stand-in.
- Codex can read an outside server's resources without asking. Its tools always ask.

**Risks:** half-finished panels weaken the demo. Finish one before starting the next, and remove anything incomplete.

---

## Phase 7: Benchmark, hardening and submission

**Purpose:** evidence, reliability and a submitted entry.

**Needs:** the P0 phases. Not Phase 6.

**Tasks: evidence**
- [x] Three benchmark tasks with hidden tests; runner that saves raw results. Each hidden test fails on the untouched code and passes with a known good solution. Tried with one pair of cheap runs, which is not part of the results
- [x] Impact accuracy fixture
- [x] 18 runs. With context the median run took in 40% fewer tokens and passed 8 of 9 times, against 9 of 9. Caveats are in bench/README.md
- [x] Results page, made from the saved runs, with quality, tokens, time, overhead and limits

**Tasks: reliability**
- [ ] Usage-limit drill with a real provider: not done, it would need a used-up plan. Tests cover a failed turn
- [x] Disconnect, restart and cancel drills with real providers. Found: closing the terminal window left a running check behind (fixed)
- [x] Keyboard, contrast and 50-node canvas pass
- [x] Redesign: chats open in place on the canvas, one Sessions page, plans inside Tasks, line colors for chat, review and subagents, a force-directed knowledge graph, page transitions. Fixed: every card vanished while one was dragged
- [x] Security pass against PLAN.md section 6. Found: no limit on a turn that never ends (added)
- [x] Fresh clone on a clean folder, following the README
- [x] GitHub Actions runs the type check, the offline tests, the build and one browser test on Ubuntu and macOS for every push
- [x] `npm run demo`: the whole path with two recorded agents, without an account or a model. The browser test follows it
- [x] Claude agents' commands run in Claude Code's sandbox, checked live on macOS. Codex is unchanged, and the README says what that means

**Tasks: submission**
- [x] README: what it does, setup, sign-in, architecture, limits, credits, AI disclosure
- [x] MIT licence; check for secrets and personal paths
- [ ] Practice recording, then final recording
- [ ] Devpost page in the correct track; you submit it

**Accept when**
- [ ] The demo works three times in a row from a clean state
- [ ] Someone else could set it up from the README alone
- [ ] Every claim in the video has evidence in the repository
- [ ] Submission confirmed on Devpost

**Risks:** usage limits hit during the benchmark. Run it in batches.
**Fallback:** fewer repeats, with the real number stated.

---

## Where each spec feature lives

| Spec section | Built in | Later or cut |
|---|---|---|
| A. Workspace and sessions | 1; team grouping in 3 | Attaching to outside IDE sessions: P3. Since built as listing local Claude Code and Codex sessions and continuing them in a worktree |
| B. Custom roles | 2 | Shareable team templates: 6 |
| C. Messages, events, canvas links | 2 | Drawing links to create automations: P3 |
| D. Manager and delegation | 3 | Native provider subagents on the canvas: P2, built for your own Claude Code chats only |
| E. Cross-model collaboration | Peer review in 2, cooperative work in 3 | Debate: 6. Competing implementations: P3 |
| F. Knowledge graph | 4 | Inferred summaries, Obsidian export: P3. JavaScript and Python are built |
| G. Context and shared memory | 4; stale alerts in 5B; measured in 7 | |
| H. Change impact | 5B | |
| I. Git integration | 5A | Pull requests and pushing: P3 |
| J. Approval inbox | 1 | |
| J. Usage, activity, notifications, GitHub, MCP, palette | 6 | Whatever isn't finished |

---

## Rules for every phase

A phase is done when:

1. Its acceptance list is ticked from a live run, not from reading code.
2. All tests pass, including earlier phases.
3. The live smoke test passes for both providers.
4. Nothing on screen is mocked or hard-coded.
5. Known limits are written in the README.
