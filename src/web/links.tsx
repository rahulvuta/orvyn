import { useState } from 'react';
import { EdgeLabelRenderer, Handle, MarkerType, Position, useInternalNode, type Edge, type EdgeProps } from '@xyflow/react';
import { Check, CircleQuestionMark, LoaderCircle, Unlink } from 'lucide-react';
import { assumptionText, overlapText, previewText, type Assumption, type Overlap, type Preview } from '../shared/impact.ts';
import type { Agent, Change, Link } from '../shared/types.ts';
import { changeLabel } from './merge.tsx';
import { lineTag, nameIn } from './notes.ts';

/** Color means relationship, everywhere in Orvyn. The values match --chat, --review, --subagent, --wait and --bad in style.css. */
export const LINES = {
  message: { name: 'Chat', color: '#5aa2ff' },
  review: { name: 'Review', color: '#ff9a4d' },
  team: { name: 'Subagent', color: '#4fd08a' },
  overlap: { name: 'Overlap', color: '#ffc857' },
  broken: { name: 'Break', color: '#ff7a78' },
} as const;
export type Line = keyof typeof LINES;

/** React Flow only draws links between nodes that have handles. Nobody can drag these. */
export const Anchors = () => (
  <>
    <Handle type="target" position={Position.Top} className="anchor" isConnectable={false} />
    <Handle type="source" position={Position.Bottom} className="anchor" isConnectable={false} />
  </>
);

export const arrow = (kind: Line) => ({ type: MarkerType.ArrowClosed, width: 15, height: 15, color: LINES[kind].color });

/** The newest change that one of the two handed in and the other reviewed. */
export const reviewed = (a: string, b: string, links: Link[], changes: Change[]) =>
  changes.findLast(
    (c) =>
      c.review !== 'none' &&
      links.some((l) => l.kind === 'review' && l.to === c.agentId && [a, b].includes(l.from) && [a, b].includes(l.to)),
  );

/** One line per pair and kind, with an arrow at each end that something was sent to. */
export function edgesFrom(links: Link[], agents: Agent[], changes: Change[]): Edge[] {
  const found = new Map<string, Edge>();
  const name = (id: string) => agents.find((a) => a.id === id)?.name;
  for (const { from, to, kind } of links) {
    const [a, b] = [from, to].sort();
    const id = `${kind}:${a}:${b}`;
    const change = kind === 'review' ? reviewed(a, b, links, changes) : undefined;
    const edge = found.get(id) ?? {
      id,
      source: a,
      target: b,
      type: kind,
      focusable: false,
      selectable: false,
      data: { label: change ? `Review of #${change.id}: ${changeLabel(change).text}` : LINES[kind].name },
      ariaLabel: `${kind === 'review' ? 'Review' : 'Messages'} between ${name(a)} and ${name(b)}`,
    };
    edge[to === b ? 'markerEnd' : 'markerStart'] = arrow(kind);
    found.set(id, edge);
  }
  return [...found.values()];
}

/** One line per pair whose unlanded edits meet, for as long as they do. It is broken if testing them together or a stated assumption said so. */
export function overlapEdges(overlaps: Overlap[], previews: Preview[], assumptions: Assumption[], agents: Agent[]): Edge[] {
  const pairs = Map.groupBy(overlaps, (o) => o.agents.toSorted().join(':'));
  return [...pairs].map(([pair, all]) => {
    const [source, target] = pair.split(':');
    const preview = previews.find((p) => p.agents.join(':') === pair);
    const meets = overlapText(all[0], nameIn(agents)) + (all.length > 1 ? `, and ${all.length - 1} more` : '');
    const expected = assumptions.filter((a) => a.state === 'broken' && [a.by, a.of].sort().join(':') === pair).map((a) => assumptionText(a, nameIn(agents)));
    const said = [preview && previewText(preview, nameIn(agents)), ...expected, meets].filter(Boolean);
    const tag = lineTag(pair, { previews, assumptions });
    const type: Line = tag ? 'broken' : 'overlap';
    return { id: `overlap:${pair}`, source, target, type, focusable: false, selectable: false, data: { label: said.join('\n'), preview, tag }, ariaLabel: said.join('. ') };
  });
}

type Tag = ReturnType<typeof lineTag>;

/** What testing the pair said, on its line: words for a break, else a small seal whose words show on pointing. */
function Verdict({ preview: p, tag, label, x, y, up }: { preview?: Preview; tag: Tag; label: string; x: number; y: number; up: boolean }) {
  if (!tag) {
    if (!p || (p.state === 'waiting' && !p.testing)) return null;
    return (
      <span className="wire-seal" data-up={up} data-state={p.testing ? 'testing' : p.state} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} aria-hidden>
        {p.testing ? <LoaderCircle /> : p.state === 'passes' ? <Check /> : <CircleQuestionMark />}
      </span>
    );
  }
  // A click reaches the line's own handler, which opens the chat where every name can be read.
  return (
    <button className="wire-tag nopan nodrag" data-up={up} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} aria-label={label} title={label}>
      {tag.testing ? <LoaderCircle className="spin" /> : <Unlink />}
      <strong>{tag.head}</strong>
      <span>{tag.names[0]}</span>
      {tag.names.length > 1 && <small>+{tag.names.length - 1}</small>}
    </button>
  );
}

/** A wire from the side of one card to the facing side of the other. A pair with chat and review gets two, side by side. */
function Wire({ id, source, target, type, data, markerStart, markerEnd }: EdgeProps) {
  const [over, hover] = useState(false);
  const a = useInternalNode(source),
    b = useInternalNode(target);
  if (!a?.measured.width || !b?.measured.width) return null;
  const kind = type as Line;
  const box = (n: typeof a) => {
    const w = n.measured.width! / 2,
      h = n.measured.height! / 2;
    return { x: n.internals.positionAbsolute.x + w, y: n.internals.positionAbsolute.y + h, w: w + 5, h: h + 5 };
  };
  const [p, q] = [box(a), box(b)];
  const dx = q.x - p.x,
    dy = q.y - p.y;
  const above = Math.abs(dy) - p.h - q.h;
  // A team hangs below its lead, so its lines never leave from the side and run behind a teammate.
  const upright = above > (kind === 'team' ? 40 : Math.abs(dx) - p.w - q.w);
  const side = kind === 'message' ? -18 : kind === 'review' ? 18 : kind === 'overlap' || kind === 'broken' ? 34 : 0;
  const [sx, sy] = [Math.sign(dx) || 1, Math.sign(dy) || 1];
  let [x1, y1, x2, y2] = upright
    ? [p.x + side, p.y + sy * p.h, q.x + side, q.y - sy * q.h]
    : [p.x + sx * p.w, p.y + side, q.x - sx * q.w, q.y + side];
  const bend = Math.max(26, (upright ? Math.abs(y2 - y1) : Math.abs(x2 - x1)) / 2);
  let path = upright
    ? `M${x1},${y1} C${x1},${y1 + sy * bend} ${x2},${y2 - sy * bend} ${x2},${y2}`
    : `M${x1},${y1} C${x1 + sx * bend},${y1} ${x2 - sx * bend},${y2} ${x2},${y2}`;
  let [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2];
  const preview = data?.preview as Preview | undefined, tag = data?.tag as Tag;
  // Two cards side by side leave no room for words between them, so a broken line hangs under both, tag and all.
  if (tag && !upright) {
    const [ya, yb] = [p.y + p.h - 5, q.y + q.h - 5];
    if (Math.abs(ya - yb) > 100) {
      // One is open: the tag goes under the closed card, where the chat does not cover it.
      const [short, tall, to] = ya < yb ? [p, q, -sx] : [q, p, sx];
      [x1, y1, x2, y2] = [tall.x - to * (tall.w - 5), Math.min(ya, yb) + 36, short.x, Math.min(ya, yb)];
      [mx, my] = [x2, y1];
      path = `M${x1},${y1} H${x2} V${y2}`;
    } else {
      // Past a card in between it dips deeper, so that its tag does not sit on the tags of the neighbors.
      my = Math.max(ya, yb) + (Math.abs(dx) > 500 ? 82 : 30);
      [x1, y1, x2, y2] = [p.x - sx * 40, ya, q.x + sx * 40, yb];
      mx = (x1 + x2) / 2;
      const low = (8 * my - y1 - y2) / 6;
      path = `M${x1},${y1} C${x1},${low} ${x2},${low} ${x2},${y2}`;
    }
  }
  // React Flow draws the lines of a chosen card above the others, so what stands on them has to go up with them.
  const up = !!(a.selected || b.selected);
  return (
    <g className="wire" data-kind={kind} data-over={over} onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
      <path className="wire-glow" d={path} />
      {/* The dashes of a broken line are measured in pixels, not in shares of the path. */}
      <path className="wire-core" d={path} pathLength={kind === 'broken' ? undefined : 1} markerStart={markerStart} markerEnd={markerEnd} />
      {!!data?.live && <path className="wire-flow" d={path} />}
      {!markerStart && <circle className="wire-port" cx={x1} cy={y1} r={3.5} />}
      {!markerEnd && <circle className="wire-port" cx={x2} cy={y2} r={3.5} />}
      <path id={id} className="react-flow__edge-interaction" d={path} fill="none" strokeOpacity={0} strokeWidth={26} />
      {data?.event != null && (
        <circle
          key={String(data.event)}
          r="6"
          className="wire-packet"
          style={{ offsetPath: `path("${path}")`, animationDirection: data.reverse ? 'reverse' : 'normal' }}
        />
      )}
      {(preview || tag) && (
        <EdgeLabelRenderer>
          <Verdict preview={preview} tag={tag} label={String(data!.label)} x={mx} y={my} up={up} />
        </EdgeLabelRenderer>
      )}
      {over && !tag && (
        <EdgeLabelRenderer>
          <div
            className="wire-label"
            data-kind={kind}
            style={{ transform: `translate(-50%, -50%) translate(${mx}px, ${my}px)` }}
          >
            {String(data?.label ?? LINES[kind].name)}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

export const edgeTypes = { message: Wire, review: Wire, team: Wire, overlap: Wire, broken: Wire };
