import { useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  CircleDashed,
  Clock,
  FileCode2,
  ListChecks,
  Link2,
  Loader,
  Play,
  Search,
  UserRound,
} from 'lucide-react';
import type { State } from '../shared/types.ts';
import type { PlanTask } from '../shared/plan.ts';
import { Mark, Emblem, Tile } from './ui.tsx';
import { planLabel } from './plans.tsx';
import { NAMES } from './panels.tsx';

const LANES = [
  { state: 'planned', title: 'Backlog', Icon: CircleDashed, hue: '#9aa3b2' },
  { state: 'running', title: 'Working', Icon: Loader, hue: '#5aa2ff' },
  { state: 'blocked', title: 'Blocked', Icon: AlertCircle, hue: '#ff7a78' },
  { state: 'done', title: 'Done', Icon: CheckCircle2, hue: '#4fd08a' },
] as const;
const lane = (state: PlanTask['state']) => LANES.find((l) => l.state === state)!;

export function Tasks({
  state,
  focus,
  plan,
  add,
}: {
  state: State;
  focus(id: string): void;
  plan(id: number | null): void;
  add(manager: boolean): void;
}) {
  const [key, select] = useState('');
  const [query, search] = useState('');
  const plans = state.plans.filter((p) => !['canceled', 'replaced'].includes(p.state));
  const items = plans
    .flatMap((p) =>
      p.tasks
        .filter((t) => t.state !== 'canceled')
        .map((t) => ({ p, t, id: p.id + '/' + t.id, a: state.agents.find((a) => a.id === t.agentId) })),
    )
    .filter(({ t, a, p }) => [t.title, t.id, t.role, a?.name, p.goal].join(' ').toLowerCase().includes(query.toLowerCase()));
  // One task is always open beside the board, the one most likely to matter first.
  const current =
    items.find((x) => x.id === key) ??
    items.find((x) => x.t.state === 'blocked') ??
    items.find((x) => x.t.state === 'running') ??
    items[0];
  if (!state.plans.length)
    return (
      <section className="surface grow placeholder">
        <Emblem size={56} />
        <p>A plan splits one goal into tasks for several agents. Nothing starts until you approve it.</p>
        <button className="primary" onClick={() => add(true)}>
          Plan with a manager
        </button>
      </section>
    );
  const title = (planId: number, id: string) => plans.find((p) => p.id === planId)!.tasks.find((t) => t.id === id);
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
                      {done} of {p.tasks.length} done · {tag.text}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>
          <label className="find-field">
            <Search />
            <input type="search" placeholder="Filter tasks" aria-label="Filter tasks, plans or agents" value={query} onChange={(e) => search(e.target.value)} />
          </label>
        </div>
        <div className="board">
          {LANES.map(({ state: of, title: name, Icon, hue }) => {
            const list = items.filter((x) => x.t.state === of);
            return (
              <section className="lane" key={of} data-state={of} style={{ '--hue': hue } as CSSProperties}>
                <h3>
                  <Icon />
                  {name}
                  <span>{list.length}</span>
                </h3>
                <div className="lane-cards">
                  {list.map(({ a, t, p, id }) => {
                    const waits = t.dependsOn.map((d) => title(p.id, d)).filter((d) => d && d.state !== 'done');
                    return (
                      <button key={id} className="task-card" aria-pressed={id === current?.id} onClick={() => select(id)}>
                        {a ? (
                          <Mark provider={a.provider} />
                        ) : t.provider ? (
                          <Mark provider={t.provider} />
                        ) : (
                          <Tile hue={hue}>
                            <UserRound />
                          </Tile>
                        )}
                        <span className="task-text">
                          <strong>{t.title}</strong>
                          <span className="task-meta">
                            <code>{t.id}</code>
                            {a?.name ?? t.role}
                          </span>
                          <span className="task-state">
                            <Icon />
                            {of === 'planned'
                              ? waits.length
                                ? `Waits for ${waits.length === 1 ? waits[0]!.id : `${waits.length} tasks`}`
                                : 'Ready to start'
                              : of === 'blocked'
                                ? t.detail || 'Blocked'
                                : name}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                  {!list.length && <p className="lane-empty">Nothing here</p>}
                </div>
              </section>
            );
          })}
        </div>
      </div>
      {current && (
        <section className="surface scroll task-detail" key={current.id} style={{ '--hue': lane(current.t.state).hue } as CSSProperties}>
          <header>
            {current.a ? (
              <Mark provider={current.a.provider} />
            ) : (
              <Tile hue={lane(current.t.state).hue}>
                <UserRound />
              </Tile>
            )}
            <span>
              <h2>{current.t.title}</h2>
              <code>{current.t.id}</code>
            </span>
          </header>
          <p className="state-pill">{current.t.state === 'planned' ? 'Backlog' : lane(current.t.state).title}</p>
          {current.t.detail && <p className="muted">{current.t.detail}</p>}

          <h3>
            <ListChecks />
            Acceptance criteria
          </h3>
          <ul className="checks">
            {current.t.acceptance.map((s, i) => (
              <li key={i} data-done={current.t.state === 'done'}>
                {current.t.state === 'done' ? <CheckCircle2 aria-label="Met" /> : <Circle aria-hidden="true" />}
                {s}
              </li>
            ))}
          </ul>

          <h3>
            <Link2 />
            Depends on
          </h3>
          {current.t.dependsOn.length ? (
            <ul className="deps">
              {current.t.dependsOn.map((id) => {
                const on = title(current.p.id, id);
                const { Icon, hue, title: name } = lane(on?.state ?? 'planned');
                return (
                  <li key={id} style={{ '--hue': hue } as CSSProperties}>
                    <Icon />
                    <span className="grow" title={on?.title}>
                      {on?.title ?? id}
                    </span>
                    <small>{name}</small>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">Nothing. It can start at once.</p>
          )}

          <h3>
            <UserRound />
            Assigned agent
          </h3>
          {current.a ? (
            <button className="assignee" onClick={() => focus(current.a!.id)}>
              <Mark provider={current.a.provider} />
              <span>
                <strong>
                  {current.a.name}, {current.t.role}
                </strong>
                <small>
                  {NAMES[current.a.provider]} · {current.a.model}
                </small>
              </span>
            </button>
          ) : (
            <p className="muted">
              <Clock className="inline" /> A {current.t.role} starts when what it waits for has landed.
            </p>
          )}

          <h3>
            <FileCode2 />
            Scope
          </h3>
          <p className="chips">
            {current.t.files.length ? current.t.files.map((f) => <code key={f}>{f}</code>) : <span>Not named</span>}
          </p>
          <details>
            <summary>Instructions</summary>
            <p>{current.t.instructions}</p>
          </details>

          <div className="detail-actions">
            {current.a && (
              <button className="primary" onClick={() => focus(current.a!.id)}>
                <Play />
                Open agent
              </button>
            )}
            <button onClick={() => plan(current.p.id)}>View plan</button>
          </div>
        </section>
      )}
    </>
  );
}
