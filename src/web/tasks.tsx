import { useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  CircleDashed,
  Copy,
  FileCode2,
  GitCommitHorizontal,
  GitMerge,
  Link2,
  ListChecks,
  Loader,
  MessageSquare,
  Play,
  Plus,
  Search,
  UserRound,
} from 'lucide-react';
import type { Agent, Change, Provider, State } from '../shared/types.ts';
import type { PlanTask } from '../shared/plan.ts';
import { sessionLane, type Summary } from '../shared/recovery.ts';
import type { SavedSession, SessionTask } from '../shared/sessions.ts';
import { FileReach, type Marks } from './impact.tsx';
import { changeLabel } from './merge.tsx';
import { NAMES } from './panels.tsx';
import { planLabel } from './plans.tsx';
import type { Past } from './recovery.tsx';
import { doneOf, TaskRows } from './session-tasks.tsx';
import { keyOf } from './sessions.tsx';
import { ago, Mark, reveal, Tile } from './ui.tsx';

const LANES = [
  { lane: 'planned', name: 'Backlog', none: 'Nothing left over', Icon: CircleDashed, hue: '#9aa3b2' },
  { lane: 'running', name: 'Working', none: 'No one is working', Icon: Loader, hue: '#5aa2ff' },
  { lane: 'blocked', name: 'Blocked', none: 'Nothing is stuck', Icon: AlertCircle, hue: '#ff7a78' },
  { lane: 'done', name: 'Done', none: 'Nothing finished yet', Icon: CheckCircle2, hue: '#4fd08a' },
] as const;
type Lane = (typeof LANES)[number]['lane'];
const laneOf = (lane: Lane) => LANES.find((l) => l.lane === lane)!;

type Step = { text: string; state: 'done' | 'open' };
/** One piece of work, wherever it was started: a task of a plan, an Orvyn agent, or a conversation in Claude Code or Codex with its tasks. */
type Card = {
  id: string;
  lane: Lane;
  title: string;
  /** The short name people call it by. */
  code: string;
  provider?: Provider;
  who: string;
  /** Where the work runs: a role and model, or the app it was started in. */
  where: string;
  /** What it is doing or waiting for. */
  line: string;
  at?: number;
  about?: string;
  asked?: string[];
  steps: Step[];
  /** What a conversation says it consists of. Its card is in every lane that has one of them. */
  tasks?: SessionTask[];
  waits?: { id: string; title: string; lane: Lane }[];
  files: string[];
  commits: string[];
  change?: Change;
  plan?: number;
  chat?: string;
};

const planLane = (s: PlanTask['state']): Lane => (s === 'canceled' ? 'done' : s);

function fromPlans(state: State): Card[] {
  return state.plans
    .filter((p) => !['canceled', 'replaced'].includes(p.state))
    .flatMap((p) =>
      p.tasks
        .filter((t) => t.state !== 'canceled')
        .map((t): Card => {
          const a = state.agents.find((a) => a.id === t.agentId);
          const waits = t.dependsOn.flatMap((d) => p.tasks.find((x) => x.id === d) ?? []);
          const left = waits.filter((w) => w.state !== 'done');
          return {
            id: `${p.id}/${t.id}`,
            lane: planLane(t.state),
            title: t.title,
            code: t.id,
            provider: a?.provider ?? t.provider ?? undefined,
            who: a?.name ?? t.role,
            where: a ? `${t.role}, ${a.model}` : 'Starts when what it waits for has landed',
            line:
              t.state === 'planned'
                ? left.length
                  ? `Waits for ${left.length === 1 ? left[0].title : `${left.length} tasks`}`
                  : 'Ready to start'
                : t.detail || (t.state === 'running' && a ? a.activity : laneOf(planLane(t.state)).name),
            about: t.instructions,
            steps: t.acceptance.map((text) => ({ text, state: t.state === 'done' ? 'done' : 'open' })),
            waits: waits.map((w) => ({ id: w.id, title: w.title, lane: planLane(w.state) })),
            files: t.files,
            commits: [],
            change: a && state.changes.findLast((x) => x.agentId === a.id),
            plan: p.id,
            chat: a?.id,
          };
        }),
    );
}

const AGENT_LANE: Record<Agent['status'], Lane> = {
  queued: 'running',
  running: 'running',
  waiting: 'running',
  completed: 'done',
  blocked: 'blocked',
  failed: 'blocked',
  disconnected: 'blocked',
  canceled: 'done',
};

function fromAgents(state: State): Card[] {
  const planned = new Set(state.plans.flatMap((p) => p.tasks.map((t) => t.agentId)));
  return state.agents
    .filter((a) => !planned.has(a.id) && a.status !== 'canceled')
    .toReversed()
    .map((a) => ({
      id: a.id,
      lane: AGENT_LANE[a.status],
      title: a.title,
      code: a.id.slice(0, 6),
      provider: a.provider,
      who: a.name,
      where: `${a.role}, ${a.model}`,
      line: state.approvals.some((p) => p.agentId === a.id) ? 'Needs your approval' : a.status === 'completed' ? 'Finished' : a.activity,
      about: a.task === a.title ? undefined : a.task,
      steps: [],
      files: [],
      commits: [],
      change: state.changes.findLast((x) => x.agentId === a.id),
      chat: a.id,
    }));
}

/** What a conversation left open stays with it, unless it is still at work and gets to that later. */
const taskLane = (t: SessionTask, lane: Lane): Lane => (t.state === 'working' ? 'running' : t.state === 'done' ? 'done' : lane === 'running' ? 'planned' : lane);
const within = (c: Card, lane: Lane) => c.tasks?.filter((t) => taskLane(t, c.lane) === lane) ?? [];

function fromSession(s: SavedSession, row: Summary, title: string): Card {
  const left = s.tasks?.filter((t) => t.state !== 'done').length ?? 0;
  const lane: Lane = sessionLane(s.active, s.updated, row.last, left);
  const now = s.tasks?.find((t) => t.state === 'working');
  const plan = row.actions.findLast((a) => a.kind === 'plan')?.text;
  return {
    id: keyOf(s),
    lane,
    title,
    code: s.id.slice(0, 8),
    provider: s.provider,
    who: NAMES[s.provider],
    where: [s.origin === NAMES[s.provider] ? '' : s.origin, s.branch === 'HEAD' ? '' : s.branch].filter(Boolean).join(', ') || 'On this Mac',
    line:
      lane === 'running'
        ? (now?.title ?? 'Working')
        : lane === 'blocked'
          ? 'Its last turn failed'
          : lane === 'planned'
            ? left
              ? `${left} ${left === 1 ? 'task' : 'tasks'} not checked off`
              : 'Stopped before it finished'
            : 'Finished',
    at: s.updated,
    about: plan,
    asked: row.actions.filter((a) => a.kind === 'request').map((a) => a.text),
    steps: [],
    tasks: s.tasks,
    files: row.files ?? [],
    commits: row.commits ?? [],
    chat: keyOf(s),
  };
}

const Ticks = ({ steps }: { steps: Step[] }) => (
  <span className="ticks" role="img" aria-label={`${steps.filter((s) => s.state === 'done').length} of ${steps.length} done`}>
    {steps.map((s, i) => (
      <i key={i} data-state={s.state} />
    ))}
  </span>
);

const Who = ({ card: c, hue }: { card: Card; hue: string }) =>
  c.provider ? (
    <Mark provider={c.provider} />
  ) : (
    <Tile hue={hue}>
      <UserRound />
    </Tile>
  );

export function Tasks({
  state,
  past,
  focus,
  plan,
  add,
  openChange,
  onShow,
}: {
  state: State;
  past: Past;
  focus(id: string): void;
  plan(id: number | null): void;
  add(manager: boolean): void;
  openChange(id: number | string): void;
  onShow(marks: Marks): void;
}) {
  const [key, select] = useState('');
  const [query, search] = useState('');
  const sessions = past.summaries
    .filter(({ session, row }) => !session.helper && !row.unavailable)
    .map(({ session, row }) => fromSession(session, row, past.titleOf(session, row)))
    .sort((a, b) => b.at! - a.at!);
  const cards = [...fromPlans(state), ...fromAgents(state), ...sessions].filter((c) =>
    [c.title, c.code, c.who, c.where, c.line, ...(c.asked ?? []), ...(c.tasks ?? []).map((t) => t.title)].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  // One task is always open beside the board, the one most likely to matter first.
  const current = cards.find((c) => c.id === key) ?? cards.find((c) => c.lane === 'blocked') ?? cards.find((c) => c.lane === 'running') ?? cards[0];
  return (
    <>
      <div className="column grow tasks-main">
        <div className="plan-bar">
          <div className="plan-chips" role="list" aria-label="Plans">
            {state.plans.toReversed().map((p) => {
              const tag = planLabel(p),
                done = p.tasks.filter((t) => t.state === 'done').length;
              return (
                <button role="listitem" className="plan-chip" key={p.id} data-tone={tag.tone} onClick={() => plan(p.id)}>
                  <span className="pie" style={{ '--done': `${(done / Math.max(1, p.tasks.length)) * 100}%` } as CSSProperties} />
                  <span>
                    <strong>{p.goal}</strong>
                    <small>
                      {done} of {p.tasks.length} done, {tag.text.toLowerCase()}
                    </small>
                  </span>
                </button>
              );
            })}
            {!state.plans.length && (
              <button className="plan-chip add" onClick={() => add(true)}>
                <Plus />
                <span>
                  <strong>Split a goal between agents</strong>
                  <small>A manager writes the plan, you approve it</small>
                </span>
              </button>
            )}
          </div>
          {past.loading && <small role="status">Reading conversations on this Mac…</small>}
          <label className="find-field">
            <Search />
            <input type="search" placeholder="Filter tasks" aria-label="Filter tasks, plans or agents" value={query} onChange={(e) => search(e.target.value)} />
          </label>
        </div>
        <div className="board">
          {LANES.map(({ lane, name, none, Icon, hue }) => {
            const list = cards.map((c) => ({ c, tasks: within(c, lane) })).filter(({ c, tasks }) => c.lane === lane || tasks.length);
            return (
              <section className="lane" key={lane} data-state={lane} data-empty={!list.length} style={{ '--hue': hue } as CSSProperties}>
                <h3>
                  <Icon />
                  {name}
                  <span>{list.reduce((sum, { tasks }) => sum + (tasks.length || 1), 0)}</span>
                </h3>
                <div className="lane-cards">
                  {list.map(({ c, tasks }) => (
                    <button key={c.id} className="task-card" aria-pressed={c === current} onClick={() => {
                        select(c.id);
                        reveal('.task-detail');
                      }}>
                      <Who card={c} hue={hue} />
                      <span className="task-text">
                        <strong>{c.title}</strong>
                        <span className="task-meta">
                          <code>{c.code}</code>
                          {c.who}
                        </span>
                        {c.steps.length > 1 && <Ticks steps={c.steps} />}
                        {tasks.length > 0 && <TaskRows tasks={tasks} max={5} brief />}
                        <span className="task-state">
                          <Icon />
                          <span className="grow">{!tasks.length ? c.line : tasks.length > 5 ? `${tasks.length} tasks, ${tasks.length - 5} more` : `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`}</span>
                          {c.at && <small>{ago(c.at, 'narrow')}</small>}
                        </span>
                      </span>
                    </button>
                  ))}
                  {!list.length && <p className="lane-empty">{past.loading ? 'Reading…' : query ? 'No matches' : none}</p>}
                  {lane === 'done' && past.more && (
                    <button className="quiet older" onClick={past.next} disabled={past.loading}>
                      Show older work
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
        {past.errors.map((e, i) => (
          <small key={i} className="error">
            {e}
          </small>
        ))}
      </div>
      {current && <Detail key={current.id} card={current} {...{ focus, plan, openChange, onShow }} />}
    </>
  );
}

const Part = ({ icon, title, children }: { icon: ReactNode; title: ReactNode; children: ReactNode }) => (
  <section>
    <h3>
      {icon}
      {title}
    </h3>
    {children}
  </section>
);

function Detail({
  card: c,
  focus,
  plan,
  openChange,
  onShow,
}: {
  card: Card;
  focus(id: string): void;
  plan(id: number): void;
  openChange(id: number | string): void;
  onShow(marks: Marks): void;
}) {
  const [copied, copy] = useState(false);
  const { name, hue, Icon } = laneOf(c.lane);
  const done = c.steps.filter((s) => s.state === 'done').length;
  const saved = !!c.asked;
  return (
    <aside className="surface task-detail" style={{ '--hue': hue } as CSSProperties}>
      <header>
        <Who card={c} hue={hue} />
        <span>
          <h2>{c.title}</h2>
          <button className="quiet copy" title="Copy" onClick={() => void navigator.clipboard.writeText(c.code).then(() => copy(true))}>
            <code>{c.code}</code>
            {copied ? <Check /> : <Copy />}
          </button>
        </span>
      </header>
      <div className="scroll">
        <p className="state-pill">
          <Icon />
          <b>{name}</b>
        </p>
        {![name, 'Finished'].includes(c.line) && <p className="task-line">{c.line}</p>}
        {c.about && <p className="task-about">{c.about}</p>}
        {c.steps.length > 0 && (
          <Part
            icon={<ListChecks />}
            title={
              <>
                Acceptance criteria
                <small>
                  {done} of {c.steps.length}
                </small>
              </>
            }
          >
            <ul className="checks">
              {c.steps.map((s, i) => (
                <li key={i} data-state={s.state}>
                  {s.state === 'done' ? <CheckCircle2 aria-label="Done" /> : <Circle aria-label="Open" />}
                  {s.text}
                </li>
              ))}
            </ul>
          </Part>
        )}
        {c.tasks && (
          <Part icon={<ListChecks />} title={<>Tasks<small>{doneOf(c.tasks)}</small></>}>
            <TaskRows tasks={c.tasks} />
          </Part>
        )}
        {!!c.waits?.length && (
          <Part icon={<Link2 />} title="Depends on">
            <ul className="deps">
              {c.waits.map((w) => {
                const on = laneOf(w.lane);
                return (
                  <li key={w.id} style={{ '--hue': on.hue } as CSSProperties}>
                    <on.Icon />
                    <span className="grow">{w.title}</span>
                    <small>{on.name}</small>
                  </li>
                );
              })}
            </ul>
          </Part>
        )}
        {!!c.asked?.length && (
          <Part icon={<MessageSquare />} title="You asked">
            <ul className="asked">
              {c.asked.slice(-3).map((text, i) => (
                <li key={i}>{text}</li>
              ))}
            </ul>
          </Part>
        )}
        <Part icon={<UserRound />} title={saved ? 'Conversation' : 'Assigned agent'}>
          <button className="assignee" disabled={!c.chat} onClick={() => focus(c.chat!)}>
            <Who card={c} hue={hue} />
            <span>
              <strong>{c.who}</strong>
              <small>{c.where}</small>
            </span>
          </button>
        </Part>
        {c.change && (
          <Part icon={<GitMerge />} title="Change">
            <button className="assignee" onClick={() => openChange(c.change!.id)}>
              <span>
                <strong>{c.change.summary}</strong>
                <small>
                  #{c.change.id}, {changeLabel(c.change).text.toLowerCase()}
                </small>
              </span>
            </button>
          </Part>
        )}
        {c.commits.length > 0 && (
          <Part icon={<GitCommitHorizontal />} title="Commits">
            <p className="chips">
              {c.commits.slice(-8).map((h) => (
                <button key={h} onClick={() => openChange(h)}>
                  <code>{h.slice(0, 7)}</code>
                </button>
              ))}
            </p>
          </Part>
        )}
        {c.files.length > 0 && (
          <Part icon={<FileCode2 />} title={saved ? 'Files it wrote' : 'Scope'}>
            <p className="chips">
              {c.files.slice(-8).map((f) => (
                <code key={f} title={f}>
                  {f.split('/').slice(-2).join('/')}
                </code>
              ))}
              {c.files.length > 8 && <span>{c.files.length - 8} more</span>}
            </p>
          </Part>
        )}
        <FileReach files={c.files} title={c.title} onShow={onShow} />
      </div>
      <footer>
        {c.chat && (
          <button className="primary" onClick={() => focus(c.chat!)}>
            <Play />
            {saved ? 'Open conversation' : 'Open agent'}
          </button>
        )}
        {c.plan !== undefined && <button onClick={() => plan(c.plan!)}>View plan</button>}
      </footer>
    </aside>
  );
}
