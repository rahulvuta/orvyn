import { useState } from 'react';
import { CircleDashed, Loader, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { State } from '../shared/types.ts';
import { Mark } from './ui.tsx';

export function Tasks({ state, focus, plan }: { state: State; focus(id: string): void; plan(id: number | null): void }) {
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
  const current = items.find((x) => x.id === key) ?? items[0];
  return (
    <>
      <div className="column grow">
        <div className="row board-tools">
          <input type="search" placeholder="Filter tasks, plans or agents" value={query} onChange={(e) => search(e.target.value)} />
          <button className="primary" onClick={() => plan(null)}>
            New plan
          </button>
        </div>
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
              <section className="surface scroll" key={state}>
                <h3 className="row">
                  <Icon />
                  {title}
                  <small>{list.length}</small>
                </h3>
                {list.map(({ a, t, id }) => (
                  <button key={id} className="pick tile" aria-pressed={id === current?.id} onClick={() => select(id)}>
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
        <section className="surface scroll context">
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
