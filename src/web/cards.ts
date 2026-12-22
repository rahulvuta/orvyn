import type { Node } from '@xyflow/react';

const alike = (a: object = {}, b: object = {}) => Object.entries(b).every(([k, v]) => (a as Record<string, unknown>)[k] === v);

/** Updates what the cards show and keeps what React Flow knows about them: their measured size, and where they are now.
 *  React Flow hides a card without a measured size. */
export function merge<T extends Node>(old: T[], wanted: T[]): T[] {
  const had = new Map(old.map((n) => [n.id, n]));
  const next = wanted.map((w) => {
    const o = had.get(w.id);
    if (!o) return w;
    const data = alike(o.data, w.data) ? o.data : w.data;
    if (data === o.data && o.selected === w.selected && alike(o.style, w.style)) return o;
    return { ...o, ...w, position: w.type === 'planned' ? w.position : o.position, data };
  });
  return next.length === old.length && next.every((n, i) => n === old[i]) ? old : next;
}
