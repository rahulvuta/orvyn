import { pausedByOrvyn, type LiveMessage } from '../shared/types.ts';

/** Something to tell the user about, and what to open for it. */
export type News = { id: number; title: string; body: string; agentId: string; change?: number };

/**
 * Picks the news out of the live stream. The stream starts after the loaded state and replays only what a returning
 * browser missed, so what was there when the page loaded is never news. Ids are remembered one by one, because an event
 * can arrive just after a later one that it caused, and a reconnect may then repeat that later one.
 * shortcut: a plan waiting for approval is not news, add it once plans are in the event log.
 */
export function freshNews() {
  const seen = new Set<number>();
  return (m: LiveMessage): News | null => {
    if (m.kind !== 'event' || seen.has(m.event.id)) return null;
    seen.add(m.event.id);
    const { event, agent, approval, change } = m;
    const at = { id: event.id, agentId: agent.id };
    // `approval` and `change` are as they are now: a replayed event may already be dealt with.
    if (approval && event.data.state === 'pending' && approval.state === 'pending') return { ...at, title: `${agent.name} needs your approval`, body: approval.action };
    if (event.type === 'status' && event.data.from && event.data.to === 'waiting' && pausedByOrvyn(agent)) return { ...at, title: `${agent.name} is paused`, body: agent.activity };
    if (!change || event.data.state !== change.state) return null;
    const about = { ...at, change: change.id };
    if (change.state === 'awaiting') return { ...about, title: `Change #${change.id} needs your approval to land`, body: change.summary };
    if (change.state === 'blocked') return { ...about, title: `Change #${change.id} is blocked`, body: `${change.summary}\n${change.detail}` };
    if (change.state === 'landed') return { ...about, title: `Change #${change.id} landed`, body: change.summary };
    return null;
  };
}
