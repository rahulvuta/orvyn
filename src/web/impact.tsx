import { useEffect, useState } from 'react';
import { Share2 } from 'lucide-react';
import { byName, type FileUsers } from '../shared/graph.ts';
import { post } from './api.ts';
import type { Affected, Alert, Impact, SymbolChange } from '../shared/impact.ts';
import type { Agent, Change } from '../shared/types.ts';

export type Found = { impact: Impact | null; alerts: Alert[] };
/** What to light up in the graph, by node id. */
export type Marks = { title: string; ids: Record<string, 'changed' | 'affected'> };

const HOW: Record<SymbolChange['change'], string> = { added: 'new', removed: 'removed', signature: 'signature changed', doc: 'description changed', body: 'changed inside' };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function marksOf(c: Change, i: Impact): Marks {
  const ids: Marks['ids'] = {};
  for (const a of [...i.affected, ...i.tests, ...i.relies.affected]) ids[a.id] = 'affected';
  for (const s of [...i.changes, ...i.relies.changes]) if (s.change !== 'added') ids[s.id] = 'changed';
  return { title: `#${c.id}`, ids };
}

/** Test runners mark a failure at the start of its line. */
const failed = (output: string, name: string) => output.split('\n').some((l) => /^\s*(✖|✗|✕|×|not ok|FAIL)/.test(l) && l.includes(name));

const Contract = ({ of: c }: { of: SymbolChange }) => (
  <div className="finding">
    <p><strong>{c.name}</strong> <span className="muted">{HOW[c.change]}, <span className="code">{c.file}:{c.line}</span></span></p>
    {c.change !== 'body' && c.before && <pre data-side="before"><span className="muted">Before</span>{'\n'}{c.before}</pre>}
    {c.change !== 'body' && c.after && <pre data-side="after"><span className="muted">{c.before ? 'Now' : 'New'}</span>{'\n'}{c.after}</pre>}
  </div>
);

const Places = ({ list, output = '' }: { list: Affected[]; output?: string }) => (
  <ul className="places">{list.map((a) => (
    <li key={a.id}><strong>{a.name}</strong> {a.kind === 'test' && failed(output, a.name) && <span className="status" data-tone="bad">Failed</span>} <span className="muted">{a.edited && a.kind !== 'test' ? 'also edited here' : a.steps > 1 ? `${a.steps} steps away` : a.ran ? 'ran this code last time' : ''} <span className="code">{a.file}:{a.usedAt ?? a.line}</span>{a.steps === 1 && byName(a.link)}</span></li>
  ))}</ul>
);

/** Landed code that a change relies on and that is no longer what it was. Shown beside the failure it likely explains. */
export function Cause({ impact: i, output }: { impact: Impact | null; output: string }) {
  if (!i?.relies.changes.length) return null;
  return (
    <div className="review">
      <h3>Landed since this was started</h3>
      {i.relies.changes.map((c) => <Contract key={c.id} of={c} />)}
      <p>This change relies on it here:</p>
      <Places list={i.relies.affected.map((a) => ({ ...a, edited: false }))} output={output} />
    </div>
  );
}

export function Reach({ change, found, agents, output, onShow }: { change: Change; found: Found | null; agents: Agent[]; output: string; onShow(marks: Marks): void }) {
  const i = found?.impact;
  const working = !i && ['submitted', 'validating', 'awaiting'].includes(change.state);
  if (!i) return working ? <div><h3>What it could affect</h3><p className="muted">Working it out.</p></div> : null;
  const told = found.alerts;
  const altered = i.changes.filter((c) => c.change !== 'added'), added = i.changes.length - altered.length;
  const rejected = new Set(i.breaks?.map((b) => b.id));
  const mayBreak = i.affected.filter((a) => a.risk === 'break' && !rejected.has(a.id)), mayDiffer = i.affected.filter((a) => a.risk === 'behavior' && !rejected.has(a.id)), unsorted = i.affected.filter((a) => !a.risk);
  const marks = marksOf(change, i);
  return (
    <div className="review">
      <h3>What it could affect</h3>
      {i.problem && <p className="error">This could not be worked out: {i.problem}</p>}
      {!i.problem && <>
        {altered.map((c) => <Contract key={c.id} of={c} />)}
        {!altered.length && <p className="muted">It changes no existing function, type or constant.</p>}
        {added > 0 && <p className="muted">{plural(added, 'new piece')} of code, which nothing landed uses yet.</p>}
        {!!i.breaks?.length && <><p>The compiler rejects this here:</p><ul className="places">{i.breaks.map((b) => <li key={`${b.id} ${b.message}`}><strong>{b.id.split('#')[1]}</strong> {b.message} <span className="muted code">{b.file}:{b.line}</span></li>)}</ul></>}
        {mayBreak.length > 0 && <><p>{plural(mayBreak.length, rejected.size ? 'more place' : 'place')} may break:</p><Places list={mayBreak} /></>}
        {mayDiffer.length > 0 && <><p>{plural(mayDiffer.length, 'place')} may behave differently:</p><Places list={mayDiffer} /></>}
        {unsorted.length > 0 && <><p>{plural(unsorted.length, 'place')} in the code {unsorted.length === 1 ? 'depends' : 'depend'} on that:</p><Places list={unsorted} /></>}
        {i.tests.length > 0 && <><p>{plural(i.tests.length, 'test')} {i.tests.length === 1 ? 'covers' : 'cover'} it:</p><Places list={i.tests} output={output} /></>}
        {i.uncertain.length > 0 && <><p>Maybe also here. The compiler cannot tell where these lead:</p><ul className="places">{i.uncertain.map((u) => <li key={`${u.file}:${u.line}`}><span className="code">{u.text} {u.file}:{u.line}</span></li>)}</ul></>}
        {told.map((a) => <p key={a.agentId}>{agents.find((x) => x.id === a.agentId)?.name} was told, because {a.reason}.</p>)}
        {Object.keys(marks.ids).length > 0 && <div className="row"><button onClick={() => onShow(marks)}>Show in graph</button></div>}
        <p className="muted">A prediction from the code graph. It never replaces your check command.</p>
      </>}
    </div>
  );
}

/** The files whose code reaches into these ones, as the landed code is now. Nothing when the graph has none of them. */
export function FileReach({ files, title, onShow }: { files: string[]; title: string; onShow(marks: Marks): void }) {
  const [found, set] = useState<FileUsers | null>(null);
  useEffect(() => {
    let gone = false;
    set(null);
    if (files.length) void post<FileUsers>('graph/users', { files }).then((r) => { if (!gone) set(r); }, () => {});
    return () => { gone = true; };
  }, [files.join('\n')]);
  if (!found?.known.length) return null;
  const { known, users } = found;
  const ids: Marks['ids'] = { ...Object.fromEntries(users.map((u) => [u.file, 'affected'])), ...Object.fromEntries(known.map((f) => [f, 'changed'])) };
  return (
    <section className="reach">
      <h3><Share2 />Code graph</h3>
      <button className="reach-open" onClick={() => onShow({ title, ids })}>
        <span className="reach-dots" aria-hidden="true">{known.slice(0, 5).map((f) => <i key={f} data-mark="changed" />)}{users.slice(0, 9).map((u) => <i key={u.file} data-mark="affected" />)}</span>
        <span><strong>{users.length ? `${plural(users.length, 'file')}${users.length === 60 ? ' or more' : ''} ${users.length === 1 ? 'depends' : 'depend'} on this` : 'Nothing else depends on this'}</strong><small>Show in the knowledge graph</small></span>
      </button>
      {users.length > 0 && <ul className="places">{users.slice(0, 5).map((u) => <li key={u.file}><span className="code grow">{u.file}</span><small>{plural(u.ties, 'link')}</small></li>)}</ul>}
    </section>
  );
}
