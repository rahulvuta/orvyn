import { useEffect, useState } from 'react';
import type { Agent, Change, CheckResult, State, Validation } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';
import { Cause, Reach, type Found, type Marks } from './impact.tsx';
import { Diff, useAction } from './panels.tsx';
import { ReviewActions, Reviews } from './review.tsx';

export function changeLabel(c: Change): Label {
  switch (c.state) {
    case 'submitted': return c.review === 'pending' ? { text: 'In review', tone: 'working' } : c.review === 'stuck' ? { text: 'Review needs you', tone: 'needs' } : c.review === 'changes_requested' ? { text: 'Changes requested', tone: 'bad' } : { text: 'In line', tone: 'idle' };
    case 'validating': return { text: 'Testing', tone: 'working' };
    case 'awaiting': return { text: 'Ready to land', tone: 'needs' };
    case 'blocked': return { text: 'Blocked', tone: 'bad' };
    case 'landed': return { text: 'Landed', tone: 'done' };
    case 'canceled': case 'replaced': return { text: 'Canceled', tone: 'idle' };
  }
}

const Seconds = ({ since }: { since: number }) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <>{Math.max(0, Math.round((now - since) / 1000))} s</>;
};

/** Changes travel left to right into the branch. Blocked ones step out of line until they are fixed. */
export function MergeLine({ state, onOpen, onSettings }: { state: State; onOpen(id: number): void; onSettings(): void }) {
  const open = state.changes.filter((c) => c.state !== 'landed' && c.state !== 'canceled');
  const landed = state.changes.filter((c) => c.state === 'landed');
  const order = (c: Change) => (['awaiting', 'validating'].includes(c.state) ? 2 : c.state === 'submitted' ? 1 : 0);
  // The one closest to landing sits next to the branch.
  const line = [...open].sort((a, b) => order(a) - order(b) || b.id - a.id);
  return (
    <section className="line" aria-label="Merge line">
      <h2>Merge line</h2>
      {!state.project!.checkCommand && <p className="line-note">Nothing can land until Orvyn knows how to test this repository. <button onClick={onSettings}>Set a check command</button></p>}
      <ol>
        {line.map((c) => {
          const tag = changeLabel(c);
          return (
            <li key={c.id}><button className="change" data-tone={tag.tone} onClick={() => onOpen(c.id)} title={[c.summary, c.detail, c.impact].filter(Boolean).join('\n')}>
              <strong>#{c.id}</strong> <span className="change-text">{c.summary}</span>
              <span className="status" data-tone={tag.tone}>{tag.text}{c.state === 'validating' && <> <Seconds since={c.at} /></>}</span>
              {c.impact && <span className="change-impact">{c.impact}</span>}
            </button></li>
          );
        })}
        {!line.length && state.project!.checkCommand && <li className="muted">Submit an agent's work and it is tested here before it lands.</li>}
      </ol>
      <p className="branch"><span className="code">orvyn/integration</span> <span className="muted">{landed.length ? `${landed.length} landed` : 'nothing landed yet'}</span></p>
    </section>
  );
}

const result = (r: CheckResult | null, waiting = 'Not run') => !r ? { text: waiting, tone: 'idle' } : r.code === 0 ? { text: `Passes, ${(r.ms / 1000).toFixed(1)} s`, tone: 'done' } : { text: `Fails, ${(r.ms / 1000).toFixed(1)} s`, tone: 'bad' };

export function LandCard({ change: c, onOpen }: { change: Change; onOpen(): void }) {
  const { busy, run, error } = useAction();
  return (
    <article className="approval">
      <p><strong>#{c.id}</strong> is ready to land</p>
      <p>{c.summary}</p>
      <p className="muted">{c.review === 'approved' ? 'An agent from the other provider approved it.' : 'No agent approved it.'} {c.detail}.{c.impact && ` Predicted: ${c.impact}.`} Landing moves <span className="code">orvyn/integration</span>, not your own branch.</p>
      {error}
      <div className="row"><button onClick={onOpen}>See the change</button><button className="needs" disabled={busy} onClick={() => run(() => post(`changes/${c.id}/land`))}>Land it</button></div>
    </article>
  );
}

export function ChangePanel({ focus,change: c, agent, agents, onShow }: {focus(id:string):void; change: Change; agent?: Agent; agents: Agent[]; onShow(marks: Marks): void }) {
  const [found, setFound] = useState<{ validation: Validation | null; diff: string } | null>(null);
  const [reach, setReach] = useState<Found | null>(null);
  const loading = useAction();
  const { busy, run, error } = useAction();
  const load = () => loading.run(async () => { const [change, impact] = await Promise.all([get<NonNullable<typeof found>>(`changes/${c.id}`), get<Found>(`changes/${c.id}/impact`)]); setFound(change); setReach(impact); });
  useEffect(() => { void load(); }, [c]);
  const v = c.state === 'validating' || c.state === 'submitted' ? null : found?.validation;
  const tag = changeLabel(c);
  const act = (action: string) => run(async () => { await post(`changes/${c.id}/${action}`); await load(); });
  const rows: [string, CheckResult | null][] = v ? [['This change by itself', v.alone], ['The landed code by itself', v.before], ['Both together', v.together]] : [];
  return (
    <>
      <section className="head pad">
        <h2>#{c.id} <span className="status" data-tone={tag.tone}>{tag.text}</span></h2>
        <p>{c.summary}</p>
        <p className="muted">By {agent?.name}{c.detail && <>. {c.detail}</>}{c.state === 'validating' && <>, <Seconds since={c.at} /></>}</p>
        <div className="row">
          {agent&&<button onClick={()=>focus(agent.id)}>Open {agent.name}</button>}
          {c.state === 'awaiting' && <button className="needs" disabled={busy} onClick={() => act('land')}>Land it</button>}
          {c.state === 'blocked' && v && !v.sentAt && agent?.status !== 'canceled' && <button className="primary" disabled={busy} onClick={() => act('send')}>Send to {agent?.name}</button>}
          {['submitted', 'validating', 'awaiting', 'blocked'].includes(c.state) && <button disabled={busy} onClick={() => act('cancel')}>Cancel change</button>}
        </div>
        <ReviewActions change={c} author={agent?.name} />
        {error}
      </section>
      <div className="split evidence">
      <div className="scroll">
        <h3>Proposed changes</h3>
        <small className="code">{c.base.slice(0,8)} → {c.head.slice(0,8)}</small>
        {found && <Diff diff={found.diff} />}
        {loading.error}
      </div>
      <div className="scroll">
        <h3>Validation</h3>
        {!v?.together&&<p className="muted">{c.state==='validating'?'Running checks…':'No combined test result available.'}</p>}
        {v?.sentAt && c.state === 'blocked' && <p className="muted">{agent?.name} has this evidence and the landed code, and can hand in a fixed version.</p>}
        {v && v.conflicts.length > 0 && <div><h3>Git could not merge</h3>{v.conflicts.map((f) => <p key={f} className="code">{f}</p>)}</div>}
        {v?.together && <table><tbody>{rows.filter(([, r]) => r).map(([name, r]) => { const t = result(r); return <tr key={name}><th scope="row">{name}</th><td><span className="status" data-tone={t.tone}>{t.text}</span></td></tr>; })}</tbody></table>}
        {c.state === 'blocked' && <Cause impact={reach?.impact ?? null} output={v?.together?.output ?? ''} />}
        {v?.together && <details open={v.together.code !== 0}><summary>Output of <span className="code">{v.together.command}</span></summary><pre className="output">{v.together.output || 'No output.'}</pre></details>}
        <Reach change={c} found={reach} agents={agents} output={v?.together?.output ?? ''} onShow={onShow} />
        <Reviews focus={focus} change={c} agents={agents} />
      </div>
      </div>
    </>
  );
}
