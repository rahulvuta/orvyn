import { useEffect, useRef, useState } from 'react';
import { ACTIVITY_TYPES, type ActivityPage, type Agent, type LogEvent } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { post } from './api.ts';
import { useAction } from './panels.tsx';

const APPROVAL: Record<string, Label> = { pending: { text: 'Needs you', tone: 'needs' }, allowed: { text: 'Allowed', tone: 'done' }, declined: { text: 'Declined', tone: 'bad' }, expired: { text: 'Expired', tone: 'idle' } };
const TOOL: Record<string, string> = { started: 'started', ok: 'ran', failed: 'ran, but it failed' };

/** One event in a few words, and the text that goes with it. */
function describe({ type, data: d }: LogEvent): { what: string; text: string; code?: boolean; tag?: Label } {
  switch (type) {
    case 'approval': return { what: 'asked to do this', text: d.action, code: true, tag: APPROVAL[d.state] };
    case 'tool': return { what: TOOL[d.state] ?? d.state, text: d.summary, code: true };
    case 'task': return { what: 'was given a task', text: d.text };
    case 'text': return { what: 'said', text: d.text };
    case 'user': return { what: `heard from ${d.from ?? 'you'}`, text: d.text };
    case 'message': return { what: `wrote to ${d.to}`, text: d.text };
    case 'review': return { what: `${d.verdict === 'approved' ? 'approved' : d.verdict ? 'asked for changes in' : 'started reviewing'} #${d.change} by ${d.to}`, text: d.text ?? '' };
    case 'change': return { what: `change #${d.id}${d.state ? ` ${d.state === 'awaiting' ? 'ready to land' : d.state}` : ''}`, text: d.detail };
    default: return { what: d.to === 'completed' ? 'finished its turn' : d.to ?? '', text: d.detail ?? '' };
  }
}

const when = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ActivityPanel({ approvalsOnly,agents, latest, onAgent, onChange }: { approvalsOnly:boolean; agents: Agent[]; latest: number; onAgent(id: string): void; onChange(id: number): boolean }) {
  const [filter, setFilter] = useState({ agent: '', task: '', type: approvalsOnly?'approval':'', search: '' });
  const [page, setPage] = useState<ActivityPage | null>(null);
  const [older, setOlder] = useState(false);
  const { busy, run, error } = useAction();
  const now = useRef(filter);
  now.current = filter;
  const ask = (before?: number) => post<ActivityPage>('activity', { ...filter, task: Number(filter.task), before });
  const set = (change: Partial<typeof filter>) => { setOlder(false); setFilter((f) => ({ ...f, ...change })); };

  // New events come in while you look at the first page. Further down the list stays still.
  useEffect(() => {
    if (older) return;
    let old = false;
    const timer = setTimeout(() => run(async () => { const found = await ask(); if (!old) setPage(found); }), 150);
    return () => { old = true; clearTimeout(timer); };
  }, [filter, older, older || latest]);

  const more = () => run(async () => {
    const next = await ask(page!.events.at(-1)!.id);
    if (now.current !== filter) return; // you chose another filter meanwhile
    setOlder(true);
    setPage({ ...next, events: [...page!.events, ...next.events], tasks: page!.tasks });
  });
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? 'An agent';
  const open = (e: LogEvent) => { const id = e.type === 'change' ? e.data.id : e.type === 'review' ? e.data.change : null; if (id === null || !onChange(id)) onAgent(e.agentId); };
  const tasks = page?.tasks.filter((t) => !filter.agent || t.agentId === filter.agent) ?? [];
  return (
    <section className="scroll">
      <h2>Activity</h2>
      <input type="search" aria-label="Search the activity" placeholder="Search" value={filter.search} onChange={(e) => set({ search: e.target.value })} spellCheck={false} />
      <div className="filters">
        <label>Agent<select value={filter.agent} onChange={(e) => set({ agent: e.target.value, task: '' })}><option value="">All</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}, {a.role}</option>)}</select></label>
        <label>Type<select value={filter.type} onChange={(e) => set({ type: e.target.value })}><option value="">All</option>{Object.entries(ACTIVITY_TYPES).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}</select></label>
        <label>Task<select value={filter.task} onChange={(e) => set({ task: e.target.value })}><option value="">All</option>{tasks.map((t) => <option key={t.id} value={t.id}>{name(t.agentId)}: {t.title.split('\n')[0]}</option>)}</select></label>
      </div>
      {error}
      {older && <button onClick={() => setOlder(false)}>Back to the newest</button>}
      {page && !page.events.length && <p className="muted">{Object.values(filter).some(Boolean) ? 'Nothing matches.' : 'Nothing has happened yet.'}</p>}
      <ol className="activity">
        {page?.events.map((e) => {
          const { what, text, code, tag } = describe(e);
          return (
            <li key={e.id}><button className="pick" onClick={() => open(e)}>
              <span className="row"><span className="grow"><strong>{name(e.agentId)}</strong> {what}</span>{tag && <span className="status" data-tone={tag.tone}>{tag.text}</span>}<time className="muted" dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time></span>
              {text && <span className={`role-text${code ? ' code' : ''}`}>{text}</span>}
            </button></li>
          );
        })}
      </ol>
      {page?.more && <button disabled={busy} onClick={more}>Show older</button>}
    </section>
  );
}
