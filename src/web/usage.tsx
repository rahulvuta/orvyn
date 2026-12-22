import { PastUsage, usePast } from './recovery.tsx';
import { useEffect, useState } from 'react';
import type { Agent, AgentUsage, Limits, Provider } from '../shared/types.ts';
import { get } from './api.ts';
import { count, NAMES, useAction } from './panels.tsx';

const when = (at: number) =>
  new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function UsagePanel({ agents, past, open }: { agents: Agent[]; past: ReturnType<typeof usePast>; open(id: string): void }) {
  const [rows, setRows] = useState<AgentUsage[] | null>(null);
  const { run, error } = useAction();
  const reported = agents.filter((a) => a.usage);
  // Read again whenever an agent is added or a provider reports more.
  useEffect(() => {
    void run(async () => setRows(await get('usage')));
  }, [agents.length, ...['input', 'output'].map((k) => reported.reduce((n, a) => n + a.usage![k as 'input'], 0))]);
  const known = rows?.filter((r) => r.usage) ?? [];
  const total = (k: 'input' | 'cached' | 'output') => known.reduce((n, r) => n + r.usage![k], 0);
  const sum = (k: 'input' | 'cached' | 'output') => count(total(k));
  return (
    <>
      <section className="scroll surface grow">
        <PastUsage past={past} open={open} />
        <h2>Orvyn-managed usage</h2>
        {known.length > 0 && (
          <div className="metrics">
            {(['input', 'cached', 'output'] as const).map((k) => (
              <article key={k} className="tile">
                <small>{k}</small>
                <h2>{sum(k)}</h2>
                <meter aria-label={k + ' tokens'} max={Math.max(1, total('input'), total('output'))} value={total(k)} />
              </article>
            ))}
          </div>
        )}
        <h3>Tokens in this project</h3>
        {error}
        {rows && !rows.length && <p className="muted">No Orvyn-managed agents yet.</p>}
        {rows && rows.length > 0 && (
          <table className="usage">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Input</th>
                <th scope="col">Cached</th>
                <th scope="col">Output</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    {r.name}, {r.model}
                    <br />
                    <small>
                      {r.usage && r.at
                        ? `Reported by ${NAMES[r.provider]}, ${when(r.at)}`
                        : `Not reported by ${NAMES[r.provider]} yet`}
                    </small>
                  </th>
                  {r.usage ? (
                    <>
                      <td>{count(r.usage.input)}</td>
                      <td>{count(r.usage.cached)}</td>
                      <td>{count(r.usage.output)}</td>
                    </>
                  ) : (
                    <td colSpan={3} className="muted">
                      Missing
                    </td>
                  )}
                </tr>
              ))}
              <tr>
                <th scope="row">
                  Total
                  <br />
                  <small>
                    {known.length
                      ? `Added up by Orvyn from ${known.length} of ${rows.length} agents, ${when(Math.max(...known.map((r) => r.at ?? 0)))}`
                      : 'No agent has reported yet'}
                  </small>
                </th>
                {known.length ? (
                  <>
                    <td>{sum('input')}</td>
                    <td>{sum('cached')}</td>
                    <td>{sum('output')}</td>
                  </>
                ) : (
                  <td colSpan={3} className="muted">
                    Missing
                  </td>
                )}
              </tr>
            </tbody>
          </table>
        )}
        <p className="muted">
          Input includes cached tokens. Providers report when a turn ends, so a turn that is running or was cut off is not counted.
        </p>
      </section>
      <section className="scroll surface limits">
        <PlanLimits provider="codex" />
        <PlanLimits provider="claude" />
      </section>
    </>
  );
}

/** Read when the panel opens and when you ask, because each read starts the provider's own program. */
function PlanLimits({ provider }: { provider: Provider }) {
  const [read, setRead] = useState<Limits | null>(null);
  const { busy, run, error } = useAction();
  const load = () => run(async () => setRead(await get(`usage/limits/${provider}`)));
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <h3>{NAMES[provider]} plan limits</h3>
      {error}
      {read?.problem && <p>{read.problem}</p>}
      {read && read.limits.length > 0 && (
        <table className="usage">
          <thead>
            <tr>
              <th scope="col">Window</th>
              <th scope="col">Used</th>
              <th scope="col">Resets</th>
            </tr>
          </thead>
          <tbody>
            {read.limits.map((l) => (
              <tr key={l.name}>
                <th scope="row">{l.name}</th>
                <td>{l.used === null ? 'Not reported' : `${l.used}%`}</td>
                <td>{l.resetsAt === null ? 'Not reported' : when(l.resetsAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row">
        <small className="grow" role="status">
          {busy ? 'Reading' : read && `From ${read.source || NAMES[provider]}, ${when(read.at)}`}
        </small>
        <button disabled={busy} aria-label={`Read ${NAMES[provider]} limits again`} onClick={load}>
          Read again
        </button>
      </div>
    </>
  );
}
