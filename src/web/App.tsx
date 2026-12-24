import { usePast, PastRecords } from './recovery.tsx';
import { Sessions, useLibrary, keyOf } from './sessions.tsx';
import { useState, useRef, useEffect } from 'react';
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
  Ellipsis,
} from 'lucide-react';
import { Canvas } from './canvas.tsx';
import { Menu } from './menu.tsx';
import { Logo, moves, Emblem, Settings, defaults, Tile, useSaved } from './ui.tsx';
import { Tasks } from './tasks.tsx';
import type { Agent, Approval } from '../shared/types.ts';
import { ActivityPanel } from './activity.tsx';
import { post, useOrvyn } from './api.ts';
import { GitHubPanel } from './github.tsx';
import { haltedAgents, Inbox as ApprovalInbox } from './inbox.tsx';
import { Integrations } from './integrations.tsx';
import { GraphView } from './graph.tsx';
import type { Marks } from './impact.tsx';
import { ChangesPage, MergeLine } from './merge.tsx';

import type { News } from './news.ts';
import { firstChange } from './notes.ts';
import { needsYou, PlanPanel } from './plans.tsx';
import { notify } from './notify.tsx';
import { Inspector, NewAgent, OpenProject, overlapNotes } from './panels.tsx';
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
        : { text: /^(Interrupted|Reached)/.test(a.activity) ? 'Paused' : 'Waiting', tone: 'idle' };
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

/** Key, name, icon, the hue that marks the page and, where the name is too long for the phone bar, a shorter one. */
const menu = [
  ['canvas', 'Canvas', Waypoints, '#5aa2ff'],
  ['git', 'Integration queue', GitMerge, '#ff9a4d', 'Queue'],
  ['sessions', 'Sessions', MessagesSquare, '#3ecfc0'],
  ['tasks', 'Tasks', SquareKanban, '#a78bfa'],
  ['graph', 'Knowledge graph', Share2, '#ec7fd0', 'Graph'],
  ['inbox', 'Approvals', Inbox, '#ffc857'],
  ['usage', 'Usage', Gauge, '#8b9bff'],
  ['activity', 'Activity', History, '#a8d65c'],
  ['mcp', 'Integrations', Plug, '#4fd08a'],
  ['roles', 'Agent library', Bot, '#ff8b9c'],
  ['settings', 'Settings', Gear, '#aeb3bc'],
] as const;
type Page = (typeof menu)[number][0] | 'project' | 'github' | 'plan' | 'new';
/** Which menu entry a page belongs to. */
const section = (page: Page): Page =>
  page === 'project' ? 'settings' : page === 'github' ? 'git' : page === 'plan' ? 'tasks' : page === 'new' ? 'sessions' : page;
/** Pages you open now and then. They share the More entry so the ones you work in stand out. */
const tucked: readonly Page[] = ['usage', 'activity', 'mcp', 'roles'];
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
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [marks, setMarks] = useState<Marks | null>(null);
  const [template, copy] = useState<number>();
  const openItem = useRef((_: News) => {});
  const { state, live, typing, problem, reload } = useOrvyn((n) => notify(n, () => openItem.current(n)));
  const library = useLibrary(state?.project?.path ?? '');
  const [historical, chooseHistory] = useState<boolean>();
  const past = usePast(library, ['activity', 'usage', 'git', 'tasks', 'mcp'].includes(route.show));
  const go = (show: Page, id?: number | string, role?: string) => {
    // Keep the selected conversation or proposal stable when new work arrives.
    chooseHistory(undefined);
    if (id === undefined && show === 'sessions') id = state?.agents.at(-1)?.id;
    if (id === undefined && show === 'git') id = firstChange(state?.changes ?? [])?.id;
    const update = () => {
      setSearch(null);
      copy(undefined);
      setRoute({ show, id, role });
    };
    if (show === route.show) return update();
    // The card you open grows into its page.
    const card = show === 'sessions' && document.querySelector<HTMLElement>(`[data-id$="${CSS.escape(String(id))}"] .session`);
    if (card) card.style.setProperty('view-transition-name', 'chat');
    turn(place(section(show)) >= place(section(route.show)), update);
  };
  const focus = (id: string) => go('sessions', id);
  const git = (id?: number | string) => go('git', id);
  const plan = (id: number | null) => go('plan', id ?? undefined);
  const add = (manager = false) => go('new', undefined, manager ? 'project-manager' : undefined);
  const home = () => go('canvas');
  const { show, id } = route;
  // On a phone the whole page scrolls, and the next one starts at its top.
  useEffect(() => {
    document.querySelector('.page')?.scrollTo(0, 0);
  }, [show]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearch('');
        return;
      }
      if (e.key === 'Escape') {
        if (search !== null) setSearch(null);
        else if (show !== 'graph' && !(e.target as HTMLElement).closest('input,select,textarea,.modal,.menu') && !writing()) home();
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
  if (!state) return <main className="blank">{problem || <Emblem size={64} busy />}</main>;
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
  const halted = haltedAgents(state);
  const needs = approvals.length + ready.length + stuck.length + halted.length + asking.length;
  const active = section(show);
  const [, name, Symbol, hue] = menu[place(active)];
  const title =
    { new: 'New agent', plan: 'Plan', github: 'GitHub', project: 'Repository', inbox: 'Approval inbox' }[show as string] ?? name;
  const about = {
    tasks: 'Everything your agents are doing, in Orvyn, Claude Code and Codex.',
    git: 'Changes are tested together before anything lands.',
    mcp: 'The agents, code hosting and tools Orvyn works with.',
    inbox: 'Agents stop here when they need your word.',
    usage: 'Plan limits and token use for this project.',
  }[show as string];
  const p = plans.find((p) => p.id === id);
  const hasHistory = ['activity', 'mcp'].includes(show) && id !== 'approval';
  const empty = show === 'activity' && !agents.length;
  const history = hasHistory && (historical ?? empty);
  const commands: [string, () => void][] = [
    ...menu.map(([key, name]): [string, () => void] => [name, () => go(key)]),
    ['New agent', () => add()],
    ['Plan with a manager', () => add(true)],
    ['Open repository', () => go('project')],
    ['GitHub', () => go('github')],
    ...library.all.map((s): [string, () => void] => [s.title, () => go('sessions', keyOf(s))]),
    ...agents.map((a): [string, () => void] => [a.name + ': ' + a.title, () => focus(a.id)]),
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
      overlaps={overlapNotes(agent.id, state)}
    />
  );
  const lead = agents.find((a) => a.id === p?.agentId);
  const done = () => {
    home();
    setMarks(null);
    reload();
  };
  const mark = (m: Marks) => {
    setMarks(m);
    go('graph');
  };
  const working = agents.some((a) => a.status === 'running');
  return (
    <div className="app" data-motion={prefs.motion} data-compact={prefs.compact}>
      {state.demo && (
        <p className="demo-note">
          <strong>Demo:</strong> the two agents are recorded. The merging and testing are real.
        </p>
      )}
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
      {library.arrival && id !== keyOf(library.arrival) && (
        <div className="banner session-arrival" role="status">
          <span className="grow">New session in {library.arrival.origin} · {library.arrival.title}</span>
          <button onClick={() => {
            focus(keyOf(library.arrival!));
            library.dismiss();
          }}>View session</button>
          <button className="quiet" onClick={library.dismiss}>Dismiss</button>
        </div>
      )}
      <div className="split">
        <nav aria-label="Pages">
          <div className="rail">
            {menu.map(([page, name, Symbol, , short]) =>
              tucked.includes(page) ? (
                // More stands where the first of its pages is in the list.
                page === tucked[0] && (
                  <button
                    key="more"
                    aria-label="More"
                    aria-haspopup="menu"
                    aria-expanded={!!more}
                    aria-current={tucked.includes(active) ? 'page' : undefined}
                    onClick={(e) => {
                      // Safari does not focus a clicked button, and closing the menu returns focus here.
                      e.currentTarget.focus();
                      const r = e.currentTarget.getBoundingClientRect();
                      // Beside the rail, or above the phone bar.
                      const at = matchMedia('(max-width: 800px)').matches ? { x: r.right, y: r.top - 8 } : { x: r.right + 14, y: r.top };
                      setMore(more ? null : at);
                    }}
                  >
                    <Ellipsis />
                    <span>More</span>
                  </button>
                )
              ) : (
                <button
                  key={page}
                  data-page={page}
                  aria-label={name}
                  aria-current={page === active ? 'page' : undefined}
                  onClick={() => go(page)}
                >
                  <Symbol />
                  <span data-short={short}>{name}</span>
                  {page === 'inbox' && needs > 0 && <b>{needs}</b>}
                </button>
              ),
            )}
          </div>
        </nav>
        {more && (
          <Menu
            {...more}
            label="More pages"
            close={() => setMore(null)}
            items={menu
              .filter(([page]) => tucked.includes(page))
              .map(([page, name, Symbol]) => [<Symbol />, name, () => go(page), undefined, page === active])}
          />
        )}
        {show === 'canvas' ? (
          <Canvas
            key={project.path}
            {...{ library, state, live, typing, prefs, focus, plan, add, git, go, needs }}
            search={() => setSearch('')}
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
              <Tile hue={hue}>
                <Symbol />
              </Tile>
              <div className="titles">
                <h1>{title}</h1>
                {about && <small>{about}</small>}
              </div>
              {show === 'inbox' && needs > 0 && <span className="pending">{needs} pending</span>}
              <span className="grow" />
              {hasHistory && (
                <div className="views">
                  <button aria-pressed={!history} onClick={() => chooseHistory(false)}>
                    {show === 'mcp' ? 'Connections' : 'Orvyn'}
                  </button>
                  <button aria-pressed={history} onClick={() => chooseHistory(true)}>
                    History
                  </button>
                </div>
              )}
              {active === 'git' && (
                <button onClick={() => go(show === 'github' ? 'git' : 'github')}>{show === 'github' ? 'Queue' : 'GitHub'}</button>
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
                        {a.chosen && (
                          <>
                            <h3>Why {a.model}</h3>
                            <p>{a.chosen}</p>
                          </>
                        )}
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
                {show === 'tasks' && <Tasks {...{ state, past, focus, plan, add }} openChange={git} onShow={mark} />}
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
                  <ApprovalInbox
                    state={state}
                    selected={id === undefined ? undefined : String(id)}
                    select={(key) => setRoute({ show, id: key })}
                    focus={focus}
                    plan={plan}
                    git={git}
                    history={() => go('activity', 'approval')}
                    tasks={() => go('tasks')}
                  />
                )}
                {show === 'git' && (
                  <ChangesPage
                    {...{ state, past, id, focus }}
                    select={(id) => setRoute({ show, id })}
                    onShow={mark}
                    settings={() => go('project')}
                  />
                )}
                {show === 'roles' && <RolesPanel start={(role) => go('new', undefined, role)} />}
                {show === 'mcp' && (
                  <Integrations
                    project={project}
                    onRepository={() => go('project')}
                    onRoles={() => go('roles')}
                    start={() => add()}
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
            {show === 'git' && changes.length > 0 && <MergeLine state={state} onOpen={git} onSettings={() => go('project')} />}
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
