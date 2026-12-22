import { BaseEdge, Handle, Position, useInternalNode, type Edge, type EdgeProps, type MarkerType } from '@xyflow/react';
import type { Agent, Link } from '../shared/types.ts';

/** React Flow only draws links between nodes that have handles. Nobody can drag these. */
export const Anchors = () => (
  <>
    <Handle type="target" position={Position.Top} className="anchor" isConnectable={false} />
    <Handle type="source" position={Position.Bottom} className="anchor" isConnectable={false} />
  </>
);

/** One line per pair and kind, with an arrow at each end that something was sent to. */
export function edgesFrom(links: Link[], agents: Agent[], type: MarkerType): Edge[] {
  const marker = { type, width: 18, height: 18, color: '#ac97ed' };
  const found = new Map<string, Edge>();
  const name = (id: string) => agents.find((a) => a.id === id)?.name;
  for (const { from, to, kind } of links) {
    const [a, b] = [from, to].sort();
    const id = `${kind}:${a}:${b}`;
    const edge = found.get(id) ?? {
      id,
      source: a,
      target: b,
      type: kind,
      focusable: false,
      selectable: false,
      ariaLabel: `${kind === 'review' ? 'Review' : 'Messages'} between ${name(a)} and ${name(b)}`,
    };
    if (kind === 'message') edge[to === b ? 'markerEnd' : 'markerStart'] = marker;
    found.set(id, edge);
  }
  return [...found.values()];
}

/** Curves connect real relationships. Drawn from card edge to card edge, side by side when a pair has both. */
function LinkLine({ id, source, target, type, data, markerStart, markerEnd }: EdgeProps) {
  const a = useInternalNode(source),
    b = useInternalNode(target);
  if (!a?.measured.width || !b?.measured.width) return null;
  const box = (n: typeof a) => ({
    x: n.internals.positionAbsolute.x + n.measured.width! / 2,
    y: n.internals.positionAbsolute.y + n.measured.height! / 2,
    w: n.measured.width! / 2 + 4,
    h: n.measured.height! / 2 + 4,
  });
  const [p, q] = [box(a), box(b)];
  const dx = q.x - p.x,
    dy = q.y - p.y,
    length = Math.hypot(dx, dy) || 1;
  const cut = (n: typeof p) => Math.min(dx ? n.w / Math.abs(dx) : Infinity, dy ? n.h / Math.abs(dy) : Infinity);
  const side = type === 'message' ? -14 : type === 'review' ? 14 : 0,
    ox = (-dy / length) * side,
    oy = (dx / length) * side;
  const [s, e] = [cut(p), 1 - cut(q)];
  const [x1, y1, x2, y2] = [p.x + dx * s + ox, p.y + dy * s + oy, p.x + dx * e + ox, p.y + dy * e + oy];
  const flat = Math.abs(dx) > Math.abs(dy);
  const mx = (x1 + x2) / 2,
    my = (y1 + y2) / 2;
  const path = ['M', x1, y1, 'C', flat ? mx : x1, flat ? y1 : my, flat ? mx : x2, flat ? y2 : my, x2, y2].join(' ');
  return (
    <>
      <title>{type === 'team' ? 'Delegation' : type === 'review' ? 'Review' : 'Messages'}</title>
      <BaseEdge id={id} path={path} className={'link-' + type} markerStart={markerStart} markerEnd={markerEnd} />
      {data?.event != null && (
        <circle
          key={String(data.event)}
          r="5"
          className="delivery"
          fill={data.provider === 'claude' ? '#ff9767' : '#9cafff'}
          style={{ offsetPath: 'path("' + path + '")', animationDirection: data.reverse ? 'reverse' : 'normal' }}
        />
      )}
    </>
  );
}

export const edgeTypes = { message: LinkLine, review: LinkLine, team: LinkLine };
