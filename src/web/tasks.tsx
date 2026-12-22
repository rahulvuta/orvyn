import { useState } from 'react';
import { CircleDashed, Loader, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { State } from '../shared/types.ts';
import { Mark, Ring } from './ui.tsx';
import { PlanStrip } from './plans.tsx';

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
  const items = state.plans
    .filter((p) => !['canceled', 'replaced'].includes(p.state))
    .flatMap((p) =>
      p.tasks
        .filter((t) => t.state !== 'canceled')
        .map((t) => ({ p, t, id: p.id + '/' + t.id, a: state.agents.find((a) => a.id === t.agentId) })),
    )
    .filter(({ t, a, p }) => [t.title, t.role, a?.name, p.goal].join(' ').toLowerCase().includes(query.toLowerCase()));
  const current = items.find((x) => x.id === key);
  if (!state.plans.length)
    return (
      <section className="surface grow placeholder">
        <Ring size={56} />
        <p>A plan splits one goal into tasks for several agents. Nothing starts until you approve it.</p>
        <button className="primary" onClick={() => add(true)}>
          Plan with a manager
        </button>
      </section>
    );
  return (
    <>
      <div className="column grow">
        <PlanStrip plans={state.plans} agents={state.agents} onOpen={plan} />
        <input
          className="board-tools"
          type="search"
          placeholder="Filter tasks, plans or agents"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="board">
          {(
            [
              ['planned', 'Backlog', CircleDashed],
              ['running', 'Working', Loader],
              ['blocked', 'Blocked', AlertCircle],
              ['done', 'Done', CheckCircle2],
            ] as const
          ).map(([state, title, Icon]) => {
            const list = items.filter((x) => x.t.state === state);
            return (
              <section className="lane scroll" key={state} data-state={state}>
                <h3 className="row">
                  <Icon />
                  {title}
                  <small>{list.length}</small>
                </h3>
                {list.map(({ a, t, id }) => (
                  <button key={id} className="pick task-card" aria-pressed={id === current?.id} onClick={() => select(id === key ? '' : id)}>
                    {a && <Mark provider={a.provider} />}
                    <span>
                      {t.title}
                      <small>{a?.name ?? t.role}</small>
                    </span>
                  </button>
                ))}
              </section>
            );
          })}
        </div>
      </div>
      {current && (
        <section className="surface scroll context" key={current.id}>
          <h2>{current.t.title}</h2>
          <p>{current.t.instructions}</p>
          <h3>Acceptance criteria</h3>
          {current.t.acceptance.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
          <h3>Depends on</h3>
          {current.t.dependsOn.map((id) => current.p.tasks.find((t) => t.id === id)?.title).join(', ') || 'None'}
          <h3>Scope</h3>
          <p className="code">{current.t.files.join(', ') || 'Unspecified'}</p>
          {current.a && (
            <>
              <small>{current.a.branch}</small>
              <button className="primary" onClick={() => focus(current.a!.id)}>
                Open {current.a.name}
              </button>
            </>
          )}
          <button onClick={() => plan(current.p.id)}>View plan</button>
        </section>
      )}
    </>
  );
}
