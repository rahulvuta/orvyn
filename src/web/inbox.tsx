import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileDiff as FileDiffIcon,
  GitBranch,
  GitMerge,
  Globe,
  ListChecks,
  MessageSquare,
  Plug,
  SquareKanban,
  SquareTerminal,
  Target,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import { pausedByOrvyn, type ActivityPage, type Agent, type Approval, type State } from '../shared/types.ts';
import { get, post } from './api.ts';
import { LandCard } from './merge.tsx';
import { Consequence, Diff, NAMES, useAction } from './panels.tsx';
import { AgentBudgetReached } from './budget.tsx';
import { needsYou } from './plans.tsx';
import { Alerts } from './notify.tsx';
import { ReviewCard } from './review.tsx';
import { ago, Mark, Emblem, Tile } from './ui.tsx';

const APPROVAL = {
  command: { title: 'Run a command', asks: 'wants to run a command', Icon: SquareTerminal, hue: '#ffc857' },
  files: { title: 'Change files', asks: 'wants to change files', Icon: FileDiffIcon, hue: '#5aa2ff' },
  tool: { title: 'Use a tool', asks: 'wants to use a tool', Icon: Wrench, hue: '#a78bfa' },
  outside: { title: 'Use an outside tool', asks: 'wants to use an outside tool', Icon: Plug, hue: '#4fd08a' },
  network: { title: 'Reach the network', asks: 'wants to reach the network', Icon: Globe, hue: '#5aa2ff' },
};
/** What can turn up here, for when nothing has. */
const ASKS = [
  { Icon: SquareTerminal, hue: '#ffc857', title: 'Permissions', about: 'Running a command or using a tool' },
  { Icon: ListChecks, hue: '#a78bfa', title: 'Plans', about: 'Nothing starts until you approve it' },
  { Icon: GitMerge, hue: '#ff9a4d', title: 'Changes', about: 'Tested work that is ready to land' },
  { Icon: Bot, hue: '#ff7a78', title: 'Stopped agents', about: 'One that is blocked or paused' },
];
const GROUPS = ['All', 'Permissions', 'Plans', 'Git', 'Agents'];

type Request = {
  key: string;
  group: string;
  kind: string;
  title: string;
  about: string;
  agent: string | null;
  at?: number;
  Icon: typeof Plug;
  hue: string;
  detail: ReactNode;
};

/** Agents that stopped and are not already named by a review or a plan. */
export function haltedAgents({ agents, changes, plans }: State) {
  const stuck = changes.filter((c) => c.state === 'submitted' && c.review === 'stuck');
  const asking = plans.filter(needsYou);
  return agents.filter(
    (a) =>
      (a.status === 'blocked' &&
        !stuck.some((c) => c.detail.startsWith(`${a.name} `)) &&
        !asking.some((p) => p.tasks.some((t) => t.agentId === a.id && t.state === 'blocked'))) ||
      pausedByOrvyn(a),
  );
}

export function Inbox({
  state,
  selected,
  select,
  focus,
  plan,
  git,
  history,
  tasks,
}: {
  state: State;
  selected: string | undefined;
  select(key: string): void;
  focus(id: string): void;
  plan(id: number): void;
  git(id: number): void;
  history(): void;
  tasks(): void;
}) {
  const [filter, filterBy] = useState('All');
  const [events, setEvents] = useState<ActivityPage['events']>([]);
  const { agents, approvals, changes, plans } = state;
  const answered = approvals.map((a) => a.id).join();
  useEffect(() => {
    void post<ActivityPage>('activity', { type: 'approval' }).then(
      (page) => setEvents(page.events),
      () => setEvents([]),
    );
  }, [answered, state.project?.path]);
  const who = (id: string | null) => agents.find((a) => a.id === id);

  const asking = plans.filter(needsYou);
  const stuck = changes.filter((c) => c.state === 'submitted' && c.review === 'stuck');
  const ready = changes.filter((c) => c.state === 'awaiting');
  const halted = haltedAgents(state);

  const requests: Request[] = [
    ...approvals.map((p): Request => {
      const kind = APPROVAL[p.kind];
      return {
        key: p.id,
        group: 'Permissions',
        kind: 'Permission',
        title: kind.title,
        about: p.reason || p.action,
        agent: p.agentId,
        at: events.find((e) => e.data.id === p.id)?.at,
        Icon: kind.Icon,
        hue: kind.hue,
        detail: <Permission approval={p} agent={who(p.agentId)} />,
      };
    }),
    ...asking.map((p): Request => ({
      key: 'p' + p.id,
      group: 'Plans',
      kind: 'Plan',
      title: p.state === 'proposed' ? 'Approve a plan' : p.state === 'paused' ? (p.held ? 'A plan used up its budget' : 'A plan is paused') : 'A plan is blocked',
      about: p.goal,
      agent: p.agentId,
      Icon: ListChecks,
      hue: '#a78bfa',
      detail: (
        <>
          <p>{p.goal}</p>
          <ul className="preview-list">
            {p.tasks.map((t) => (
              <li key={t.id}>
                <code>{t.id}</code>
                <span>
                  {t.title}
                  {t.state === 'blocked' && <small>{t.detail}</small>}
                </span>
              </li>
            ))}
          </ul>
          <div className="decide">
            <button className="primary" onClick={() => plan(p.id)}>
              Open the plan
              <ArrowRight />
            </button>
          </div>
        </>
      ),
    })),
    ...[...stuck, ...ready].map((c): Request => ({
      key: 'c' + c.id,
      group: 'Git',
      kind: c.state === 'awaiting' ? 'Ready to land' : 'Review',
      title: c.state === 'awaiting' ? `Land change #${c.id}` : `Review of #${c.id} needs you`,
      about: c.summary,
      agent: c.agentId,
      at: c.at,
      Icon: GitMerge,
      hue: '#ff9a4d',
      detail: (
        <>
          <Preview change={c.id} />
          {c.state === 'awaiting' ? <LandCard change={c} onOpen={() => git(c.id)} /> : <ReviewCard change={c} onOpen={() => git(c.id)} />}
        </>
      ),
    })),
    ...halted.map((a): Request => ({
      key: 'a' + a.id,
      group: 'Agents',
      kind: a.status === 'blocked' ? 'Blocked' : 'Paused',
      title: `${a.name} is ${a.status === 'blocked' ? 'blocked' : 'paused'}`,
      about: a.activity,
      agent: a.id,
      Icon: Bot,
      hue: '#ff7a78',
      detail: (
        <>
          <p>{a.activity}</p>
          <p className="muted">{a.task}</p>
          <AgentBudgetReached agent={a} />
          <div className="decide">
            <button className="primary" onClick={() => focus(a.id)}>
              Open conversation
              <ArrowRight />
            </button>
          </div>
        </>
      ),
    })),
  ];
  const list = requests.filter((r) => filter === 'All' || r.group === filter);
  const request = list.find((r) => r.key === selected) ?? list[0];
  const actor = request && who(request.agent);
  const change = actor && changes.findLast((c) => c.agentId === actor.id);
  const task = actor && plans.flatMap((p) => p.tasks).find((t) => t.agentId === actor.id);
  const resolved = events.filter((e) => e.data.state === 'allowed' || e.data.state === 'declined').slice(0, 5);

  return (
    <>
      {requests.length === 0 ? (
        <section className="surface scroll grow caught-up">
          <div className="caught-up-head">
            <Emblem size={76} busy={agents.some((a) => a.status === 'running')} />
            <h2>You're all caught up</h2>
            <p>No agent is waiting for you. When one is, its request opens here with the exact command, the reason and what happens if you allow it.</p>
          </div>
          <ul>
            {ASKS.map(({ Icon, hue, title, about }) => (
              <li key={title}>
                <Tile hue={hue}>
                  <Icon />
                </Tile>
                <span>
                  <strong>{title}</strong>
                  <small>{about}</small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <>
          <section className="surface inbox-list">
            <div className="filters-row" role="group" aria-label="Filter requests">
              {GROUPS.filter((g) => g === 'All' || g === filter || requests.some((r) => r.group === g)).map((g) => (
                <button key={g} aria-pressed={g === filter} onClick={() => filterBy(g)}>
                  {g}
                  <span>{g === 'All' ? requests.length : requests.filter((r) => r.group === g).length}</span>
                </button>
              ))}
            </div>
            <div className="scroll">
              {list.map((r) => {
                const agent = who(r.agent);
                return (
                  <button
                    className="request-card"
                    key={r.key}
                    style={{ '--hue': r.hue } as CSSProperties}
                    aria-pressed={request === r}
                    onClick={() => select(r.key)}
                  >
                    <Tile hue={r.hue}>
                      <r.Icon />
                    </Tile>
                    <span>
                      <span className="request-title">
                        <strong>{r.title}</strong>
                        {r.at && <small>{ago(r.at)}</small>}
                      </span>
                      <span className="request-about">{r.about}</span>
                      <span className="tags">
                        {agent && <span data-provider={agent.provider}>{NAMES[agent.provider]}</span>}
                        <span>{r.kind}</span>
                      </span>
                    </span>
                  </button>
                );
              })}
              {!list.length && <p className="muted">Nothing here.</p>}
            </div>
          </section>

          <section className="surface scroll grow decision" key={request?.key}>
            {request ? (
              <>
                <header style={{ '--hue': request.hue } as CSSProperties}>
                  <Tile hue={request.hue}>
                    <request.Icon />
                  </Tile>
                  <span className="grow">
                    <h2>{request.title}</h2>
                    <small>{actor ? `${actor.name} asks` : 'You wrote this plan'}</small>
                  </span>
                  <span className="kind">{request.kind}</span>
                </header>
                {request.detail}
              </>
            ) : (
              <div className="placeholder">Nothing of this kind is waiting.</div>
            )}
          </section>
        </>
      )}

      <div className="inbox-side scroll">
        <section className="surface">
          <header className="row">
            <h2 className="grow">
              <CheckCircle2 />
              Decided
            </h2>
            {resolved.length > 0 && (
              <button className="quiet" onClick={history}>
                View all
              </button>
            )}
          </header>
          {resolved.map((e) => (
            <button className="resolved" key={e.id} data-state={e.data.state} onClick={() => focus(e.agentId)}>
              <span className="verdict">{e.data.state === 'allowed' ? <Check /> : <X />}</span>
              <span>
                <span className="code">{e.data.action}</span>
                <small>
                  {e.data.state === 'allowed' ? 'Allowed' : 'Declined'} · {who(e.agentId)?.name} · {ago(e.at)}
                </small>
              </span>
            </button>
          ))}
          {!resolved.length && <p className="muted">No decisions yet.</p>}
        </section>
        {actor && (
          <section className="surface">
            <h2>Context</h2>
            {change && (
              <Context icon={<GitMerge />} title="Related change" about={change.summary} onClick={() => git(change.id)} />
            )}
            {task && <Context icon={<SquareKanban />} title="Task" about={task.title} onClick={tasks} />}
            <Context icon={<MessageSquare />} title="Conversation" about={actor.title} onClick={() => focus(actor.id)} />
          </section>
        )}
        <section className="surface">
          <Alerts />
        </section>
      </div>
    </>
  );
}

function Context({ icon, title, about, onClick }: { icon: ReactNode; title: string; about: string; onClick(): void }) {
  return (
    <button className="context-link" onClick={onClick}>
      {icon}
      <span>
        <strong>{title}</strong>
        <small>{about}</small>
      </span>
      <ChevronRight />
    </button>
  );
}

function Fact({ icon, name, children }: { icon: ReactNode; name: string; children: ReactNode }) {
  return (
    <div className="fact">
      <dt>
        {icon}
        {name}
      </dt>
      <dd>{children}</dd>
    </div>
  );
}

function Permission({ approval: p, agent }: { approval: Approval; agent?: Agent }) {
  const { busy, run, error } = useAction();
  const [copied, setCopied] = useState(false);
  const decide = (allow: boolean) => run(() => post(`approvals/${p.id}`, { allow }));
  return (
    <>
      <dl className="facts">
        <Fact icon={<SquareTerminal />} name={p.kind === 'files' ? 'Files' : p.kind === 'command' ? 'Command' : p.kind === 'network' ? 'Host' : 'Call'}>
          <span className="command">
            <code>{p.action}</code>
            <button
              className="quiet"
              aria-label="Copy"
              onClick={() => void navigator.clipboard.writeText(p.action).then(() => setCopied(true))}
            >
              {copied ? <Check /> : <Copy />}
            </button>
          </span>
        </Fact>
        {agent && (
          <Fact icon={<Mark provider={agent.provider} />} name="Asked by">
            {agent.name}, {agent.role}
          </Fact>
        )}
        {agent && (
          <Fact icon={<GitBranch />} name="Branch">
            <code>{agent.branch}</code>
          </Fact>
        )}
        {p.reason && (
          <Fact icon={<Target />} name="Reason">
            {p.reason}
          </Fact>
        )}
        <Fact icon={<TriangleAlert />} name="If you allow">
          <Consequence approval={p} agent={agent} />
        </Fact>
      </dl>
      {agent && <WorkSoFar agent={agent} />}
      {error}
      <div className="decide">
        <button disabled={busy} onClick={() => decide(false)}>
          Decline
        </button>
        <button className="primary" disabled={busy} onClick={() => decide(true)}>
          Allow once
        </button>
      </div>
    </>
  );
}

function Preview({ change }: { change: number }) {
  const [diff, setDiff] = useState('');
  useEffect(() => {
    void get<{ diff: string }>(`changes/${change}`).then(
      (found) => setDiff(found.diff),
      () => setDiff(''),
    );
  }, [change]);
  if (!diff) return null;
  return (
    <details className="preview" open>
      <summary>What it changes</summary>
      <Diff diff={diff} />
    </details>
  );
}

/** What the agent has already changed, so a request is judged with its work in view. */
function WorkSoFar({ agent }: { agent: Agent }) {
  const [diff, setDiff] = useState('');
  useEffect(() => {
    void get<{ diff: string }>(`agents/${agent.id}/diff`).then(
      (found) => setDiff(found.diff),
      () => setDiff(''),
    );
  }, [agent.id, agent.activity]);
  if (!diff) return null;
  return (
    <details className="preview">
      <summary>What {agent.name} has changed so far</summary>
      <Diff diff={diff} />
    </details>
  );
}
