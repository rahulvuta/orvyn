import { usePast, PastRecords } from './recovery.tsx';
import { Sessions, useLibrary, keyOf } from './sessions.tsx';
import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import {
  Waypoints,
  MessagesSquare,
  Share2,
  GitMerge,
  Inbox,
  Gauge,
  Plug,
  Settings as Gear,
  Search,
  ChevronDown,
  Bot,
  History,
  SquareKanban,
  Plus,
  ArrowLeft,
} from 'lucide-react';
import { Canvas } from './canvas.tsx';
import { Logo, moves, Ring, Settings, defaults, useSaved } from './ui.tsx';
import { Tasks } from './tasks.tsx';
import { changeLabel } from './merge.tsx';
import type { Agent, Approval } from '../shared/types.ts';
import { ActivityPanel } from './activity.tsx';
import { post, useOrvyn } from './api.ts';
import { GitHubPanel } from './github.tsx';
import { GraphView } from './graph.tsx';
import type { Marks } from './impact.tsx';
import { ChangePanel, LandCard, MergeLine } from './merge.tsx';

import type { News } from './news.ts';
import { needsYou, PlanCards, PlanPanel } from './plans.tsx';
import { Alerts, notify } from './notify.tsx';
import { ApprovalCard, Inspector, NewAgent, OpenProject } from './panels.tsx';
import { ReviewCard } from './review.tsx';
import { RolesPanel } from './roles.tsx';
import { UsagePanel } from './usage.tsx';

export type Label = { text: string; tone: 'working' | 'needs' | 'bad' | 'done' | 'idle' };

export function label(a: Agent, approvals: Approval[]): Label {
  switch (a.status) {
    case 'queued':
      return { text: 'Queued', tone: 'idle' };
    case 'running':
      return { text: 'Working', tone: 'working' };
    case 'waiting':
      return approvals.some((p) => p.agentId === a.id)
        ? { text: 'Needs you', tone: 'needs' }
        : { text: a.activity.startsWith('Interrupted') ? 'Paused' : 'Waiting', tone: 'idle' };
    case 'completed':
      return { text: 'Done', tone: 'done' };
    case 'blocked':
      return { text: 'Blocked', tone: 'bad' };
    case 'failed':
      return { text: 'Failed', tone: 'bad' };
    case 'disconnected':
      return { text: 'Disconnected', tone: 'bad' };
    case 'canceled':
      return { text: 'Stopped', tone: 'idle' };
  }
}

const menu = [
  ['canvas', 'Canvas', Waypoints],
  ['sessions', 'Sessions', MessagesSquare],
  ['tasks', 'Tasks', SquareKanban],
  ['graph', 'Knowledge graph', Share2],
  ['git', 'Changes', GitMerge],
  ['inbox', 'Approvals', Inbox],
  ['roles', 'Agent library', Bot],
  ['mcp', 'Integrations', Plug],
  ['usage', 'Usage', Gauge],
  ['activity', 'Activity', History],
  ['settings', 'Settings', Gear],
] as const;
type Page = (typeof menu)[number][0] | 'project' | 'github' | 'plan' | 'new';
/** Which menu entry a page belongs to. */
const section = (page: Page): Page =>
  page === 'project' ? 'settings' : page === 'github' ? 'git' : page === 'plan' ? 'tasks' : page === 'new' ? 'sessions' : page;
type Route = { show: Page; id?: number | string; role?: string };
const place = (page: Page) => menu.findIndex(([key]) => key === page);
/** Slides from one page to the next, in the direction you moved along the menu. Without motion, or in an older browser, it just changes. */
function turn(down: boolean, update: () => void) {
  if (!moves() || !document.startViewTransition) return update();
  document.documentElement.dataset.turn = down ? 'down' : 'up';
  document.startViewTransition(() => flushSync(update));
}
/** A shortcut must not leave a page that holds text you have not sent or saved. */
const writing = () =>
  !!document.querySelector('.modal') ||
  [...document.querySelectorAll<HTMLInputElement>('.page textarea, form.scroll input:not([type=radio], [type=checkbox])')].some((x) =>
    x.value.trim(),
  );

export function App() {
  const [route, setRoute] = useState<Route>({ show: 'canvas' });
  const [prefs, update] = useSaved('orvyn:preferences', defaults);
  const [search, setSearch] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [marks, setMarks] = useState<Marks | null>(null);
  const [template, copy] = useState<number>();
  const [filter, filterBy] = useState('All');
  // The marker in the menu slides to the page you are on.
  const rail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = rail.current;
    if (!el) return;
    const move = () => {
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = el.querySelector<HTMLElement>('[aria-current]')!;
      const here = el.querySelector<HTMLElement>('.here')!;
      Object.assign(here.style, { width: offsetWidth + 'px', height: offsetHeight + 'px', translate: `${offsetLeft}px ${offsetTop}px` });
    };
    move();
    const size = new ResizeObserver(move);
    size.observe(el);
    return () => size.disconnect();
  });
  const openItem = useRef((_: News) => {});
  const { state, live, typing, problem, reload } = useOrvyn((n) => notify(n, () => openItem.current(n)));
  const library = useLibrary(state?.project?.path ?? '');
  const [historical, chooseHistory] = useState<boolean>();
  const past = usePast(library, ['activity', 'usage', 'git', 'tasks', 'mcp'].includes(route.show));
  const go = (show: Page, id?: number | string, role?: string) => {
    // Keep the selected conversation or proposal stable when new work arrives.
    chooseHistory(undefined);
    if (id === undefined && show === 'sessions') id = state?.agents.at(-1)?.id;
    if (id === undefined && show === 'git') id = state?.changes.at(-1)?.id;
    const update = () => {
      setSearch(null);
      copy(undefined);
      setRoute({ show, id, role });
      filterBy('All');
    };
    if (show === route.show) return update();
    // The card you open grows into its page.
    const card = show === 'sessions' && document.querySelector<HTMLElement>(`[data-id$="${CSS.escape(String(id))}"] .session`);
    if (card) card.style.setProperty('view-transition-name', 'chat');
    turn(place(section(show)) >= place(section(route.show)), update);
  };
  const focus = (id: string) => go('sessions', id);
  const git = (id?: number) => go('git', id);
  const plan = (id: number | null) => go('plan', id ?? undefined);
  const add = (manager = false) => go('new', undefined, manager ? 'project-manager' : undefined);
  const home = () => go('canvas');
  const { show, id } = route;
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearch('');
        return;
      }
      if (e.key === 'Escape') {
        if (search !== null) setSearch(null);
        else if (show !== 'graph' && !(e.target as HTMLElement).closest('input,select,textarea,.modal') && !writing()) home();
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === 'a' && !(e.target as HTMLElement).closest('input,textarea,select') && !writing())
        go('inbox');
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [search, show]);
  // The Mac app's File > Open Folder.
  useEffect(() => {
    const open = (e: Event) =>
      void post('project', { path: (e as CustomEvent<string>).detail }).then(
        () => {
          setNotice('');
          setMarks(null);
          home();
          reload();
        },
        (error: Error) => setNotice(error.message),
      );
    window.addEventListener('orvyn:open-folder', open);
    return () => window.removeEventListener('orvyn:open-folder', open);
  });
  if (!state) return <main className="blank">{problem || <Ring size={64} busy />}</main>;
  const { project, agents, plans, approvals, changes } = state;
  if (!project)
    return (
      <main className="welcome">
        <div className="surface column">
          <Logo />
          <OpenProject
            project={null}
            onDone={() => {
              home();
              reload();
            }}
          />
          {(problem || notice) && (
            <p className="error" role="alert">
              {problem || notice}
            </p>
          )}
        </div>
      </main>
    );
  openItem.current = ({ agentId, change }) => {
    if (changes.some((c) => c.id === change)) git(change);
    else if (agents.some((a) => a.id === agentId)) focus(agentId);
    else setNotice('That item is in another repository.');
  };
  const ready = state.changes.filter((c) => c.state === 'awaiting');
  const stuck = state.changes.filter((c) => c.state === 'submitted' && c.review === 'stuck');
  const asking = plans.filter(needsYou);
  // A reviewer that stopped is already named on the card of its review.
  const blocked = agents.filter(
    (a) =>
      a.status === 'blocked' &&
      !stuck.some((c) => c.detail.startsWith(`${a.name} `)) &&
      !asking.some((p) => p.tasks.some((t) => t.agentId === a.id && t.state === 'blocked')),
  );
  const paused = agents.filter((a) => a.status === 'waiting' && a.activity.startsWith('Interrupted after')); // by Orvyn's step limit, not by the user
  const needs = approvals.length + ready.length + stuck.length + blocked.length + paused.length + asking.length;
  const active = section(show);
  const title = { new: 'New agent', plan: 'Plan', github: 'GitHub', project: 'Repository' }[show as string] ?? menu[place(active)][1];
  const p = plans.find((p) => p.id === id);
  const hasHistory = ['activity', 'git', 'tasks', 'mcp'].includes(show) && id !== 'approval';
  const empty = show === 'git' ? !changes.length : show === 'tasks' ? !plans.length : show === 'activity' && !agents.length;
  const history = hasHistory && (historical ?? empty);
  const choices = changes.toReversed();
  const c = id === undefined ? choices[0] : choices.find((c) => c.id === id);
  const commands: [string, () => void][] = [
    ...menu.map(([key, name]): [string, () => void] => [name, () => go(key)]),
    ['New agent', () => add()],
    ['Plan with a manager', () => add(true)],
    ['Open repository', () => go('project')],
    ['GitHub', () => go('github')],
    ...library.all.map((s): [string, () => void] => [s.title, () => go('sessions', keyOf(s))]),
    ...agents.map((a): [string, () => void] => [a.name + ': ' + a.task, () => focus(a.id)]),
    ...plans.flatMap((p) => [p.goal, ...p.tasks.map((t) => t.title)].map((s): [string, () => void] => [s, () => plan(p.id)])),
    ...changes.map((c): [string, () => void] => ['#' + c.id + ' ' + c.summary, () => git(c.id)]),
  ];
  const results = commands.filter(([name]) => name.toLowerCase().includes(search?.trim().toLowerCase() ?? ''));
  const chat = (agent: Agent) => (
    <Inspector
      key={agent.id}
      agent={agent}
      label={label(agent, approvals)}
      approvals={approvals.filter((p) => p.agentId === agent.id)}
      changes={changes.filter((c) => c.agentId === agent.id)}
      live={live}
      typing={typing[agent.id] ?? ''}
    />
  );
  const lead = agents.find((a) => a.id === p?.agentId);
  const tasks = [...blocked, ...paused];
  const done = () => {
    home();
    setMarks(null);
    reload();
  };
  const pending = [
    ...approvals.map((item) => ({
      group: 'Permissions',
      name: item.action,
      agent: item.agentId,
      key: item.id,
      body: <ApprovalCard approval={item} agent={agents.find((x) => x.id === item.agentId)} />,
    })),
    ...asking.map((item) => ({
      group: 'Plans',
      name: item.goal,
      agent: item.agentId,
      key: 'p' + item.id,
      body: <PlanCards plans={[item]} agents={agents} onOpen={plan} />,
    })),
    ...[...stuck, ...ready].map((item) => ({
      group: 'Git',
      name: item.summary,
      agent: item.agentId,
      key: 'c' + item.id,
      body:
        item.state === 'awaiting' ? (
          <LandCard change={item} onOpen={() => git(item.id)} />
        ) : (
          <ReviewCard change={item} onOpen={() => git(item.id)} />
        ),
    })),
    ...tasks.map((item) => ({
      group: 'Agents',
      name: item.name,
      agent: item.id,
      key: 'a' + item.id,
      body: (
        <article className="tile">
          <strong>
            {item.name} {item.status === 'blocked' ? 'is blocked' : 'is paused'}
          </strong>
          <p className="muted">{item.activity}</p>
          <button onClick={() => focus(item.id)}>Open conversation</button>
        </article>
      ),
    })),
  ].filter((r) => filter === 'All' || r.group === filter);
  const request = pending.find((r) => r.key === id) ?? pending[0];
  const actor = agents.find((a) => a.id === request?.agent);
  const working = agents.some((a) => a.status === 'running');
  return (
    <div className="app" data-motion={prefs.motion} data-compact={prefs.compact}>
      <header className="bar">
        <button className="quiet" aria-label="Orvyn canvas" onClick={home}>
          <Logo busy={working} />
        </button>
        <button title={project.path} className="quiet project" onClick={() => go('project')}>
          <span>{project.name}</span>
          <ChevronDown />
        </button>
        <button className="search" aria-label="Search" onClick={() => setSearch('')}>
          <Search />
          <span>Search or jump to</span>
          <kbd>⌘K</kbd>
        </button>
        {needs > 0 && show !== 'inbox' && (
          <button className="needs" onClick={() => go('inbox')}>
            {needs} {needs === 1 ? 'needs' : 'need'} you
          </button>
        )}
        <button className="primary" onClick={() => add()} aria-label="New agent">
          <Plus />
          <span>New agent</span>
        </button>
      </header>
      {(problem || notice) && (
        <div className="banner" role="alert">
          {problem || notice}
          {!problem && <button onClick={() => setNotice('')}>Dismiss</button>}
        </div>
      )}
      <div className="split">
        <nav aria-label="Pages">
          <div className="rail" ref={rail}>
            <i className="here" />
            {menu.map(([page, name, Symbol]) => (
              <button key={page} aria-label={name} aria-current={page === active ? 'page' : undefined} onClick={() => go(page)}>
                <Symbol />
                <span>{name}</span>
                {page === 'inbox' && needs > 0 && <b>{needs}</b>}
              </button>
            ))}
          </div>
        </nav>
        {show === 'canvas' ? (
          <Canvas
            key={project.path}
            {...{ library, state, live, typing, prefs, focus, plan, add, git }}
            warn={setNotice}
          />
        ) : show === 'graph' ? (
          <GraphView marks={marks} onClear={() => setMarks(null)} />
        ) : (
          <main className="page column grow stage">
            <div className="page-title row">
              {show === 'plan' && (
                <button className="quiet" aria-label="All tasks" title="All tasks" onClick={() => go('tasks')}>
                  <ArrowLeft />
                </button>
              )}
              <h1>{title}</h1>
              <span className="grow" />
              {hasHistory && (
                <div className="views">
                  <button aria-pressed={!history} onClick={() => chooseHistory(false)}>
                    {show === 'git' ? 'Queue' : show === 'mcp' ? 'Servers' : 'Orvyn'}
                  </button>
                  <button aria-pressed={history} onClick={() => chooseHistory(true)}>
                    {show === 'git' ? 'Commits' : 'History'}
                  </button>
                </div>
              )}
              {active === 'git' && (
                <button onClick={() => go(show === 'github' ? 'git' : 'github')}>{show === 'github' ? 'Changes' : 'GitHub'}</button>
              )}
              {show === 'tasks' && (
                <>
                  <button onClick={() => plan(null)}>Write a plan</button>
                  <button onClick={() => add(true)}>Plan with a manager</button>
                </>
              )}
            </div>
            {history ? (
              <div className="workspace" key={show + project.path}>
                <PastRecords page={show} past={past} open={focus} />
              </div>
            ) : (
              <div className="workspace" key={show}>
                {(show === 'settings' || show === 'project') && (
                  <Settings {...{ project, done, prefs, update }} repository={show === 'project'} />
                )}
                {show === 'sessions' && (
                  <Sessions
                    library={library}
                    agents={agents}
                    id={typeof id === 'string' ? id : undefined}
                    tagOf={(a) => label(a, approvals)}
                    select={focus}
                    chat={chat}
                    add={() => add()}
                    about={(a) => (
                      <>
                        <h3>Task</h3>
                        <p>{a.task}</p>
                        <h3>Folder</h3>
                        <p className="code">{a.worktree ?? 'Not made yet'}</p>
                        <h3>Now</h3>
                        <p>{a.activity}</p>
                        {plans
                          .filter((p) => p.agentId === a.id || p.tasks.some((t) => t.agentId === a.id))
                          .map((p) => (
                            <button className="pick" key={p.id} onClick={() => plan(p.id)}>
                              <span>
                                <small>Plan</small>
                                {p.goal}
                              </span>
                            </button>
                          ))}
                        {changes
                          .filter((c) => c.agentId === a.id)
                          .map((c) => (
                            <button className="pick" key={c.id} onClick={() => git(c.id)}>
                              <span>
                                <small>Change #{c.id}</small>
                                {c.summary}
                              </span>
                            </button>
                          ))}
                      </>
                    )}
                  />
                )}
                {show === 'tasks' && <Tasks {...{ state, focus, plan, add }} />}
                {show === 'new' && (
                  <div className="surface column narrow">
                    <NewAgent role={route.role} onDone={focus} />
                  </div>
                )}
                {show === 'plan' && (
                  <>
                    {lead && <section className="surface column manager chat">{chat(lead)}</section>}
                    <section className="surface column grow">
                      {id !== undefined && !p ? (
                        <div className="placeholder">Waiting for the plan…</div>
                      ) : (
                        <PlanPanel
                          template={plans.find((item) => item.id === template)}
                          key={id}
                          plan={p ?? null}
                          agents={agents}
                          onAgent={focus}
                          onSaved={plan}
                          onCopy={(id) => {
                            plan(null);
                            copy(id);
                          }}
                        />
                      )}
                    </section>
                  </>
                )}
                {show === 'inbox' && (
                  <>
                    <section className="scroll side">
                      <select aria-label="Filter requests" value={filter} onChange={(e) => filterBy(e.target.value)}>
                        {['All', 'Permissions', 'Plans', 'Git', 'Agents'].map((g) => (
                          <option key={g}>{g}</option>
                        ))}
                      </select>
                      {pending.map((r) => (
                        <button className="pick" key={r.key} aria-pressed={request === r} onClick={() => setRoute({ show, id: r.key })}>
                          <span>
                            <small>{r.group}</small>
                            {r.name.slice(0, 100)}
                          </span>
                        </button>
                      ))}
                    </section>
                    <section className="surface scroll grow">
                      {request ? (
                        <div className="request" key={request.key}>
                          {request.body}
                        </div>
                      ) : (
                        <div className="placeholder">
                          <Ring size={56} />
                          Nothing is waiting for you.
                        </div>
                      )}
                    </section>
                    <section className="scroll context">
                      {actor && (
                        <>
                          <h2>{actor.name}</h2>
                          <p>{actor.task}</p>
                          <small>{actor.branch}</small>
                          <button onClick={() => focus(actor.id)}>Open conversation</button>
                        </>
                      )}
                      <button onClick={() => go('activity', 'approval')}>Decision history</button>
                      <Alerts />
                    </section>
                  </>
                )}
                {show === 'git' && (
                  <>
                    <section className="side scroll">
                      {choices.map((x) => (
                        <button className="pick" key={x.id} aria-pressed={x === c} onClick={() => git(x.id)}>
                          <span className="grow">
                            <strong>{x.summary}</strong>
                            <small>
                              #{x.id} by {agents.find((a) => a.id === x.agentId)?.name}
                            </small>
                          </span>
                          <span className="status" data-tone={changeLabel(x).tone}>
                            {changeLabel(x).text}
                          </span>
                        </button>
                      ))}
                    </section>
                    <section className="surface column grow">
                      {c ? (
                        <ChangePanel
                          focus={focus}
                          key={c.id}
                          change={c}
                          agent={agents.find((a) => a.id === c.agentId)}
                          agents={agents}
                          onShow={(m) => {
                            setMarks(m);
                            go('graph');
                          }}
                        />
                      ) : (
                        <div className="placeholder">
                          <Ring size={56} />
                          {id ? 'This change is no longer here.' : 'Nothing has been handed in yet.'}
                          <button onClick={() => go('sessions')}>Open sessions</button>
                        </div>
                      )}
                    </section>
                  </>
                )}
                {(show === 'roles' || show === 'mcp') && (
                  <RolesPanel
                    hub={show === 'mcp'}
                    onHub={() => go(show === 'roles' ? 'mcp' : 'roles')}
                    start={(role) => go('new', undefined, role)}
                  />
                )}
                {show === 'github' && (
                  <section className="surface column grow">
                    <GitHubPanel />
                  </section>
                )}
                {show === 'usage' && <UsagePanel agents={agents} past={past} open={focus} />}
                {show === 'activity' && (
                  <section className="surface column grow">
                    <ActivityPanel
                      approvalsOnly={id === 'approval'}
                      agents={agents}
                      latest={live.at(-1)?.id ?? 0}
                      onAgent={focus}
                      onChange={(id) => {
                        const known = changes.some((c) => c.id === id);
                        if (known) git(id);
                        return known;
                      }}
                    />
                  </section>
                )}
              </div>
            )}
            {show === 'git' && !history && <MergeLine state={state} onOpen={git} onSettings={() => go('project')} />}
          </main>
        )}
      </div>
      {search !== null && (
        <div
          className="shade"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSearch(null);
          }}
        >
          <section className="surface scroll modal" role="dialog" aria-label="Search workspace">
            <input
              autoFocus
              type="search"
              placeholder="Search pages, sessions, tasks and changes"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') results[0]?.[1]();
              }}
            />
            {results.slice(0, 60).map(([name, run], i) => (
              <button className="pick" key={i} onClick={run}>
                {name.slice(0, 150)}
              </button>
            ))}
            {!results.length && <small>No matches</small>}
          </section>
        </div>
      )}
    </div>
  );
}
