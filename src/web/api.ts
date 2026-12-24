import { useCallback, useEffect, useState } from 'react';
import { freshNews, type News } from './news.ts';
import type { Approval, LiveMessage, LogEvent, State } from '../shared/types.ts';

export async function get<T>(path: string): Promise<T> { return answer(await fetch(`/api/${path}`)); }

export async function post<T = object>(path: string, body: object = {}): Promise<T> {
  return answer(await fetch(`/api/${path}`, { method: 'POST', body: JSON.stringify(body) }));
}

async function answer(r: Response) {
  const body = await r.json();
  if (!r.ok) throw new Error(body.error);
  return body;
}

const upsert = <T extends { id: string | number }>(list: T[], item: T) => list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];

/** The service is the source of truth: load once, then apply each event as it arrives. */
export function useOrvyn(onNews: (n: News) => void) {
  const [state, setState] = useState<State | null>(null);
  const [live, setLive] = useState<LogEvent[]>([]);
  const [typing, setTyping] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((n) => n + 1), []);

  useEffect(() => {
    let source: EventSource | undefined;
    let gone = false;
    get<State>('state').then((s) => {
      if (gone) return;
      setState(s); setLive([]); setTyping({}); setProblem('');
      const news = freshNews();
      source = new EventSource(`/api/events?after=${s.lastEvent}`);
      source.onopen = () => setProblem('');
      source.onerror = () => {
        if (source?.readyState !== EventSource.CLOSED) return setProblem('Orvyn is not running. Trying to reconnect.');
        get('state').then(reload, (e) => setProblem(e.message));
      };
      source.onmessage = ({ data }) => {
        const m: LiveMessage = JSON.parse(data);
        if (m.kind === 'delta') return setTyping((t) => ({ ...t, [m.agentId]: (t[m.agentId] ?? '') + m.text }));
        if (m.kind === 'plans') return setState((old) => old && { ...old, plans: m.plans });
        if (m.kind === 'overlaps') return setState((old) => old && { ...old, overlaps: m.overlaps });
        if (m.kind === 'previews') return setState((old) => old && { ...old, previews: m.previews });
        if (m.kind === 'assumptions') return setState((old) => old && { ...old, assumptions: m.assumptions });
        if (m.kind === 'change') return setState((old) => old && { ...old, changes: old.changes.map((c) => (c.id === m.change.id ? m.change : c)) });
        if (m.kind === 'agent') return setState((old) => old && { ...old, agents: old.agents.map((a) => (a.id === m.agent.id ? m.agent : a)) });
        const { event, agent, approval, change } = m;
        if (event.type === 'text' || event.type === 'status') setTyping((t) => ({ ...t, [agent.id]: '' }));
        setLive((l) => [...l, event]);
        setState((old) => old && {
          ...old, agents: upsert(old.agents, agent),
          approvals: approval ? upsert<Approval>(old.approvals, approval).filter((a) => a.state === 'pending') : old.approvals,
          links: (event.type === 'message' || event.type === 'review') && !old.links.some((l) => l.from === agent.id && l.to === event.data.toId && l.kind === event.type) ? [...old.links, { from: agent.id, to: event.data.toId, kind: event.type }] : old.links,
          changes: change ? upsert(old.changes, change).filter((c) => c.state !== 'replaced') : old.changes,
        });
        const fresh = news(m);
        if (fresh) onNews(fresh);
      };
    }, (e) => { if (!gone) setProblem(e.message); });
    return () => { gone = true; source?.close(); };
  }, [generation, reload]);

  return { state, live, typing, problem, reload };
}
