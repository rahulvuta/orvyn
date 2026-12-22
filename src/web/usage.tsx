import { PastUsage, usePast } from './recovery.tsx';
import { useEffect, useState, type CSSProperties } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Agent, AgentUsage, Limits, Provider, Usage } from '../shared/types.ts';
import { savings, type Evidence, type Range } from '../shared/savings.ts';
import { get } from './api.ts';
import { keyOf } from './sessions.tsx';
import { count, NAMES, useAction } from './panels.tsx';
import { Mark } from './ui.tsx';
import { HUES } from './brand.tsx';

const when = (at: number) =>
  new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const short = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const until = (at: number) => {
  const hours = (at - Date.now()) / 3_600_000;
  if (hours < 1) return `resets in ${Math.max(1, Math.round(hours * 60))} min`;
  return hours < 48 ? `resets in ${Math.round(hours)} h` : `resets in ${Math.round(hours / 24)} days`;
};

/** Read when it is shown and when you ask, because each read starts the provider's own program. */
function useLimits(provider: Provider) {
  const [read, setRead] = useState<Limits | null>(null);
  const { busy, run, error } = useAction();
  const load = () => run(async () => setRead(await get(`usage/limits/${provider}`)));
  useEffect(() => {
    void load();
  }, [provider]);
  return { read, busy, error, load };
}

/** One ring per plan window, filled by how much of it is used. */
function Gauges({ read, hue }: { read: Limits; hue: string }) {
  return (
    <div className="gauges">
      {read.limits.map((l) => (
        <figure key={l.name} data-high={(l.used ?? 0) >= 80}>
          <svg viewBox="0 0 36 36" aria-hidden="true" style={{ '--hue': hue } as CSSProperties}>
            <circle cx="18" cy="18" r="15" />
            {l.used !== null && <circle cx="18" cy="18" r="15" pathLength="100" strokeDasharray={`${l.used} 100`} />}
          </svg>
          <b>{l.used === null ? '?' : `${l.used}%`}</b>
          <figcaption>
            <span>{l.name}</span>
            <small>{l.resetsAt === null ? 'Reset not reported' : until(l.resetsAt)}</small>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export function PlanLimits({ provider }: { provider: Provider }) {
  const { read, busy, error, load } = useLimits(provider);
  return (
    <>
      {error}
      {read?.problem && <p className="muted">{read.problem}</p>}
      {read && read.limits.length > 0 && <Gauges read={read} hue={HUES[provider]} />}
      <div className="row">
        <small className="grow" role="status">
          {busy ? 'Reading' : read && `From ${read.source || NAMES[provider]}, ${when(read.at)}`}
        </small>
        <button disabled={busy} aria-label={`Read ${NAMES[provider]} limits again`} onClick={load}>
          <RefreshCw />
          Read again
        </button>
      </div>
    </>
  );
}

function ProviderCard({ provider, who, tokens }: { provider: Provider; who: string; tokens: number }) {
  const { read, busy, error, load } = useLimits(provider);
  const ok = !!read && !read.problem && read.limits.length > 0;
  return (
    <article className="surface provider-card" style={{ '--hue': HUES[provider] } as CSSProperties}>
      <header>
        <Mark provider={provider} />
        <span className="grow">
          <h2>{NAMES[provider]}</h2>
          <span className="link-state" data-tone={ok ? 'done' : 'idle'}>
            {busy ? 'Reading limits' : ok ? 'Limits reported' : 'Limits unavailable'}
          </span>
        </span>
        <button className="quiet" disabled={busy} title="Read limits again" aria-label={`Read ${NAMES[provider]} limits again`} onClick={load}>
          <RefreshCw />
        </button>
      </header>
      {error}
      {ok ? <Gauges read={read} hue={HUES[provider]} /> : <p className="muted none">{read?.problem}</p>}
      <footer>
        <span>{who}</span>
        <span>{short(tokens)} tokens</span>
        {read && <small className="grow">{when(read.at)}</small>}
      </footer>
    </article>
  );
}

type Row = { key: string; name: string; about: string; provider: Provider; model: string; usage: Usage; at: number | null };

/** The step between axis marks: 1, 2 or 5 times a power of ten. */
const step = (max: number) => {
  const power = 10 ** Math.floor(Math.log10(max / 4));
  return [1, 2, 5, 10].map((n) => n * power).find((s) => s * 4 >= max)!;
};

function Chart({ rows, open }: { rows: Row[]; open(id: string): void }) {
  const each = step(Math.max(1, ...rows.map((r) => Math.max(r.usage.input, r.usage.output))));
  const top = each * 4;
  const height = (n: number) => `${(n / top) * 100}%`;
  return (
    <div className="chart">
      <div className="axis" aria-hidden="true">
        {[4, 3, 2, 1, 0].map((i) => (
          <span key={i}>{short(i * each)}</span>
        ))}
      </div>
      <div className="plot">
        {rows.map((r) => (
          <button
            key={r.key}
            className="group"
            style={{ '--hue': HUES[r.provider] } as CSSProperties}
            onClick={() => open(r.key)}
            title={`${r.name}: ${count(r.usage.input)} input, ${count(r.usage.cached)} of it cached, ${count(r.usage.output)} output`}
          >
            <span className="bars">
              <span className="meter input" style={{ height: height(r.usage.input) }}>
                <b>{short(r.usage.input)}</b>
                <i style={{ height: `${(r.usage.cached / Math.max(1, r.usage.input)) * 100}%` }} />
              </span>
              <span className="meter output" style={{ height: height(r.usage.output) }}>
                <b>{short(r.usage.output)}</b>
              </span>
            </span>
            <span className="label">{r.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const rough = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 2 }).format(n);
const between = ([low, high]: Range) => (rough(low) === rough(high) ? `about ${rough(low)}` : `${rough(low)} to ${rough(high)}`);
const percent = ([low, high]: Range) => `${Math.round(low * 100)}% to ${Math.round(high * 100)}%`;
const many = (n: number, noun: string) => `${count(n)} ${noun}${n === 1 ? '' : 's'}`;

/** What Orvyn spares the agents. Counts come from this project, the token estimate from the benchmark, and it says which is which. */
function Savings({ found: e }: { found: Evidence }) {
  const s = savings(e);
  const { runs, models, passed } = s.source;
  return (
    <section className="surface panel-block savings">
      <header>
        <h2>What Orvyn saves you</h2>
        <small>
          Tokens are an estimate, based on {runs} benchmark runs on one repository with {models}. Your work may differ.
        </small>
      </header>
      {s.problem && <p className="muted">{s.problem}</p>}
      {(s.tokens || e.files > 0) && (
        <dl className="totals">
          {s.tokens && (
            <div className="highlight">
              <dd>{between(s.tokens)}</dd>
              <dt>fewer tokens read, estimated</dt>
            </div>
          )}
          {e.files > 0 && (
            <div>
              <dd>
                {count(e.unopened)} of {count(e.files)}
              </dd>
              <dt>files Orvyn gave code from were not opened</dt>
            </div>
          )}
          <div>
            <dd>{s.time.share ? percent(s.time.share) : 'No estimate'}</dd>
            <dt>{s.time.share ? 'less time in the benchmark' : 'of time saved yet'}</dt>
          </div>
        </dl>
      )}
      <small>
        Counted in this project: {count(e.given)} of {many(e.agents, 'agent')} started with context
        {e.given > 0 && `, about ${rough(e.packTokens)} tokens in all`}. {many(e.graphCalls, 'question')} to the code graph.{' '}
        {many(e.blocked, 'change')} stopped before landing.
      </small>
      <details>
        <summary>How this is worked out</summary>
        <ul>
          {s.share && (
            <li>
              <b>Tokens.</b> In the benchmark, agents with Orvyn’s context read {percent(s.share)} fewer tokens than agents without it,
              depending on the task.{' '}
              {s.tokens
                ? `Your ${e.finished.length} finished agents that write code and got context read ${rough(s.read)}. If they saved as much, they would have read ${between([s.read + s.tokens[0], s.read + s.tokens[1]])} without it. The estimate is the difference: tokens read ÷ (1 − share saved) − tokens read.`
                : 'That share is applied to your finished agents that write code and got context, once there are enough of them.'}
            </li>
          )}
          {s.tokens && (
            <li>
              <b>Cache.</b> Most tokens are read from the provider’s cache, which costs less.{' '}
              {s.fresh.saved
                ? `Of those that were not, your agents read ${rough(s.fresh.read)}, and the same sum gives ${between(s.fresh.saved)} saved.`
                : 'For those that were not, the benchmark shows no steady saving.'}
            </li>
          )}
          <li>
            <b>Not taken off.</b> {e.readers ? `${rough(e.readers)} tokens read by` : 'Tokens read by'} reviewers, managers and other agents that write no
            code, which one agent alone would not need.
          </li>
          <li>
            <b>Files.</b> Files whose code was in an agent’s first message, and that none of its commands name afterwards. Only finished agents
            count. It might not have opened them without Orvyn either.
          </li>
          <li>
            <b>Time.</b> {s.time.problem || 'The share of time saved in the benchmark, from its worst task to its best. Your agents were not timed.'}
          </li>
          <li>
            <b>Quality.</b> {passed.orvyn} benchmark runs passed with context, {passed.plain} without. That is too few to prove either way.
          </li>
        </ul>
      </details>
    </section>
  );
}

export function UsagePanel({ agents, past, open }: { agents: Agent[]; past: ReturnType<typeof usePast>; open(id: string): void }) {
  const [reported, setReported] = useState<AgentUsage[] | null>(null);
  const [found, setFound] = useState<Evidence | null>(null);
  const [wanted, show] = useState<'orvyn' | 'saved'>();
  const { run, error } = useAction();
  const counted = agents.filter((a) => a.usage);
  const read = () =>
    void run(async () => {
      setReported(await get('usage'));
      setFound(await get('usage/savings'));
    });
  // Read again whenever an agent is added, a provider reports more or an agent finishes.
  useEffect(read, [
    agents.length,
    agents.filter((a) => a.status === 'completed').length,
    ...['input', 'output'].map((k) => counted.reduce((n, a) => n + a.usage![k as 'input'], 0)),
  ]);

  const own: Row[] = (reported ?? [])
    .filter((r) => r.usage)
    .map((r) => ({
      key: r.id,
      name: r.name,
      about: agents.find((a) => a.id === r.id)?.title ?? '',
      provider: r.provider,
      model: r.model,
      usage: r.usage!,
      at: r.at,
    }));
  const saved: Row[] = past.summaries
    .filter((s) => s.row.usage)
    .map(({ session: s, row }) => ({
      key: keyOf(s),
      name: past.titleOf(s, row).slice(0, 40),
      about: s.origin,
      provider: s.provider,
      model: s.model ?? '',
      usage: row.usage!,
      at: s.updated,
    }));
  // Without agents of its own, the saved sessions are the only thing to show.
  const view = wanted ?? (own.length || !saved.length ? 'orvyn' : 'saved');
  const silent = (reported ?? []).filter((r) => !r.usage);
  const rows = view === 'orvyn' ? own : saved;
  const largest = [...rows].sort((a, b) => b.usage.input - a.usage.input).slice(0, 8);
  const total = (k: keyof Usage, list = rows) => list.reduce((n, r) => n + r.usage[k], 0);
  const cachedShare = total('input') ? Math.round((total('cached') / total('input')) * 100) : 0;
  const running = agents.filter((a) => a.status === 'running');
  const all = total('input') + total('output');
  const claude = rows.filter((r) => r.provider === 'claude');
  const share = all ? Math.round(((total('input', claude) + total('output', claude)) / all) * 100) : 0;

  return (
    <div className="scroll grow usage-page">
      <div className="usage-main">
        <div className="provider-cards">
          {(['claude', 'codex'] as const).map((p) => {
            const mine = rows.filter((r) => r.provider === p);
            const n = view === 'orvyn' ? agents.filter((a) => a.provider === p).length : mine.length;
            const noun = view === 'orvyn' ? 'agent' : 'saved session';
            return (
              <ProviderCard
                key={p}
                provider={p}
                who={`${n} ${noun}${n === 1 ? '' : 's'}${view === 'orvyn' ? ' here' : ''}`}
                tokens={total('input', mine) + total('output', mine)}
              />
            );
          })}
        </div>

        <section className="surface panel-block">
          <header className="row">
            <span className="grow">
              <h2>{view === 'orvyn' ? 'Tokens by agent' : 'Tokens by saved session'}</h2>
              <small>
                {view === 'orvyn'
                  ? 'As each provider reported them. The striped part of input came from its cache.'
                  : 'Local sessions, which can share history with each other, so no one adds them to the agents.'}
              </small>
            </span>
            <span className="views">
              <button aria-pressed={view === 'orvyn'} onClick={() => show('orvyn')}>
                Orvyn agents
              </button>
              <button aria-pressed={view === 'saved'} onClick={() => show('saved')}>
                Saved sessions
              </button>
            </span>
          </header>
          {error}
          {rows.length ? (
            <>
              <p className="chart-key">
                <span data-key="claude">Claude Code</span>
                <span data-key="codex">Codex</span>
                <span data-key="cached">Cached input</span>
                <span data-key="output">Output</span>
              </p>
              <Chart rows={largest} open={open} />
              <dl className="totals">
                <div>
                  <dt>Input</dt>
                  <dd>{short(total('input'))}</dd>
                </div>
                <div>
                  <dt>Output</dt>
                  <dd>{short(total('output'))}</dd>
                </div>
                <div>
                  <dt>Cached</dt>
                  <dd>{short(total('cached'))}</dd>
                </div>
                <div className="highlight">
                  <dd>{cachedShare}%</dd>
                  <dt>of input read from cache</dt>
                </div>
              </dl>
              {view === 'orvyn' && silent.length > 0 && (
                <small>
                  Totals come from {own.length} of {own.length + silent.length} agents. {silent.map((r) => r.name).join(', ')}{' '}
                  {silent.length === 1 ? 'has' : 'have'} not reported yet.
                </small>
              )}
              {rows.length > largest.length && <small>The chart shows the {largest.length} largest. The list below has all.</small>}
            </>
          ) : (
            <p className="muted nothing">
              {past.loading ? 'Reading local history…' : reported ? 'No tokens reported yet. Providers report when a turn ends.' : 'Reading'}
            </p>
          )}
        </section>

        {view === 'orvyn' && found && found.agents > 0 && <Savings found={found} />}

        {view === 'orvyn' && own.length > 0 && (
          <section className="surface panel-block">
            <h2>Agents</h2>
            <div className="table-scroll">
              <table className="sheet">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Task</th>
                    <th>Input</th>
                    <th>Cached</th>
                    <th>Output</th>
                    <th>Reported</th>
                  </tr>
                </thead>
                <tbody>
                  {own.map((r) => (
                    <tr key={r.key}>
                      <th>
                        <button className="pick" onClick={() => open(r.key)}>
                          <Mark provider={r.provider} />
                          <span>
                            {r.name}
                            <small>{r.model}</small>
                          </span>
                        </button>
                      </th>
                      <td className="task" title={r.about}>
                        {r.about}
                      </td>
                      <td>{count(r.usage.input)}</td>
                      <td>{count(r.usage.cached)}</td>
                      <td>{count(r.usage.output)}</td>
                      <td>{r.at ? when(r.at) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>Input includes cached tokens. A turn that is running or was cut off is not counted.</small>
          </section>
        )}
        {view === 'saved' && (
          <section className="surface panel-block">
            <PastUsage past={past} open={open} />
          </section>
        )}
      </div>

      <aside className="surface usage-side">
        <section>
          <h2>Running now</h2>
          <p className="figure">
            {running.length} <small>{running.length === 1 ? 'agent' : 'agents'}</small>
          </p>
          {running.slice(0, 6).map((a) => (
            <button className="pick" key={a.id} onClick={() => open(a.id)}>
              <Mark provider={a.provider} />
              <span>
                {a.name}
                <small>{a.title}</small>
              </span>
            </button>
          ))}
          <p className="muted">{running.length > 6 ? `And ${running.length - 6} more. ` : ''}Start as many as you like. They share your plan limits.</p>
        </section>
        <section>
          <h2>By provider</h2>
          <div className="donut" data-empty={!all} style={{ '--share': share + '%' } as CSSProperties}>
            <span>
              <b>{short(all)}</b>
              <small>tokens</small>
            </span>
          </div>
          <p className="split-key">
            <span data-key="claude">
              Claude Code <b>{all ? share : 0}%</b>
            </span>
            <span data-key="codex">
              Codex <b>{all ? 100 - share : 0}%</b>
            </span>
          </p>
        </section>
        <section>
          <h2>Source</h2>
          <p className="muted">{view === 'orvyn' ? 'What providers reported to Orvyn in this project.' : 'Local session records on this Mac.'}</p>
          <button onClick={() => (past.refresh(), read())} disabled={past.loading}>
            <RefreshCw />
            {past.loading ? 'Reading…' : 'Refresh now'}
          </button>
        </section>
      </aside>
    </div>
  );
}
