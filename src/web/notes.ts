import { assumptionText, overlapText, previewText, type Assumption, type Preview } from '../shared/impact.ts';
import type { Change, State } from '../shared/types.ts';

/** One thing to know about an agent's unlanded work. `bad` is something that already failed, `wait` something to watch. */
export type Note = { tone: 'bad' | 'wait'; text: string; /** All of what `text` may only count, such as failing tests. */ names?: string[]; /** The test an agent stated, if it breaks. */ test?: { path: string; text: string } };

/** The change the queue opens on: the first that waits for you, else the newest. */
export const firstChange = (changes: Change[]) => changes.find((c) => c.state === 'awaiting' || (c.state === 'submitted' && c.review === 'stuck')) ?? changes.findLast((c) => c.state !== 'canceled');

/** Whether testing two agents' work together found that it does not fit. */
export const bad = (p?: Preview) => p?.state === 'breaks' || p?.state === 'conflicts';

export const nameIn = (agents: State['agents']) => (id: string) => agents.find((a) => a.id === id)?.name ?? 'Another agent';

const broken = (a: Assumption) => a.state === 'broken';
const pairOf = (a: string, b: string) => [a, b].sort().join(':');

/** What stands above an agent's chat, the worst first: what does not fit, where the work meets, what testing it said. */
export function overlapNotes(id: string, { overlaps, previews, assumptions, agents }: Pick<State, 'overlaps' | 'previews' | 'assumptions' | 'agents'>): Note[] {
  const name = nameIn(agents);
  const tested = previews.filter((p) => p.agents.includes(id));
  const stated = assumptions.filter((a) => a.by === id || a.of === id);
  return [
    ...tested.filter(bad).map((p): Note => ({ tone: 'bad', text: previewText(p, name), names: p.names })),
    ...stated.filter(broken).map((a): Note => ({ tone: 'bad', text: assumptionText(a, name), names: a.names, test: { path: a.path, text: a.test } })),
    ...overlaps.filter((o) => o.agents.includes(id)).map((o): Note => ({ tone: 'wait', text: overlapText(o, name) })),
    ...tested.filter((p) => !bad(p)).map((p): Note => ({ tone: 'wait', text: previewText(p, name) })).filter((n) => n.text),
    ...stated.filter((a) => !broken(a)).map((a): Note => ({ tone: 'wait', text: assumptionText(a, name) })).filter((n) => n.text),
  ];
}

/** The words on the line of a pair whose work does not fit: what testing both found, else what a stated test did. */
export function lineTag(pair: string, { previews, assumptions }: Pick<State, 'previews' | 'assumptions'>) {
  const p = previews.find((x) => pairOf(...x.agents) === pair);
  if (p && bad(p)) return { head: p.state === 'breaks' ? `Together, ${p.names.length === 1 ? 'this test fails' : 'these tests fail'}` : 'Conflicts', names: p.names, testing: p.testing };
  const found = assumptions.filter((a) => broken(a) && pairOf(a.by, a.of) === pair);
  if (found.length) return { head: 'Breaks an assumption', names: [...new Set(found.flatMap((a) => a.names))], testing: found.some((a) => a.testing) };
}

/** The line on a card whose work does not fit another's. */
export function breakLine(id: string, { previews, assumptions, agents }: Pick<State, 'previews' | 'assumptions' | 'agents'>) {
  const name = nameIn(agents);
  const p = previews.find((x) => bad(x) && x.agents.includes(id));
  if (p) {
    const other = name(p.agents.find((x) => x !== id)!);
    return p.state === 'breaks' ? `${p.names.length === 1 ? 'Test fails' : 'Tests fail'} with ${other}: ${p.names.join(', ')}` : `Conflicts with ${other} in ${p.names.join(', ')}`;
  }
  const a = assumptions.find((x) => broken(x) && (x.by === id || x.of === id));
  // No name here: a card is narrow, and its line says who.
  return a && `Breaks an assumption: ${a.names.join(', ')}`;
}
