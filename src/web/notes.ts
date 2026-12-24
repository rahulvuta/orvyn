import { overlapText, previewText, type Preview } from '../shared/impact.ts';
import type { State } from '../shared/types.ts';

/** One thing to know about an agent's unlanded work. `bad` is something that already failed, `wait` something to watch. */
export type Note = { tone: 'bad' | 'wait'; text: string; /** All of what `text` may only count, such as failing tests. */ names?: string[] };

/** Whether testing two agents' work together found that it does not fit. */
export const bad = (p?: Preview) => p?.state === 'breaks' || p?.state === 'conflicts';

export const nameIn = (agents: State['agents']) => (id: string) => agents.find((a) => a.id === id)?.name ?? 'Another agent';

/** What stands above an agent's chat, the worst first: what does not fit, where the work meets, what testing it said. */
export function overlapNotes(id: string, { overlaps, previews, agents }: Pick<State, 'overlaps' | 'previews' | 'agents'>): Note[] {
  const name = nameIn(agents);
  const tested = previews.filter((p) => p.agents.includes(id));
  return [
    ...tested.filter(bad).map((p): Note => ({ tone: 'bad', text: previewText(p, name), names: p.names })),
    ...overlaps.filter((o) => o.agents.includes(id)).map((o): Note => ({ tone: 'wait', text: overlapText(o, name) })),
    ...tested.filter((p) => !bad(p)).map((p): Note => ({ tone: 'wait', text: previewText(p, name) })).filter((n) => n.text),
  ];
}

/** The line on a card whose work does not fit another's. */
export function breakLine(id: string, { previews, agents }: Pick<State, 'previews' | 'agents'>) {
  const p = previews.find((x) => bad(x) && x.agents.includes(id));
  if (!p) return;
  const other = nameIn(agents)(p.agents.find((x) => x !== id)!);
  return p.state === 'breaks' ? `Breaks with ${other}: ${p.names.join(', ')}` : `Conflicts with ${other} in ${p.names.join(', ')}`;
}
