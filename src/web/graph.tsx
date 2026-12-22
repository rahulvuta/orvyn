import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation } from 'd3-force';
import { Maximize2, Minus, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { EdgeKind, Found, GraphNode, GraphStatus, Link, NodeDetails, NodeKind, View, ViewNode } from '../shared/graph.ts';
import { get, post } from './api.ts';
import type { Marks } from './impact.tsx';
import { useAction } from './panels.tsx';
import { moves } from './ui.tsx';

type Mark = 'changed' | 'affected' | undefined;
/** A node as the force layout moves it. */
type Star = ViewNode & { x: number; y: number; vx?: number; vy?: number; fx?: number | null; fy?: number | null; r: number; color: string; group: string; mark: Mark };
type Thread = { source: Star; target: Star; inside: boolean };

const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
const PALETTE = ['#8ab4ff', '#ffb27d', '#7fd9a6', '#e8d28a', '#d3a4f5', '#7fd6e0', '#ff9fae', '#b8c47a'];
const CHANGED = '#ff9a4d', AFFECTED = '#5aa2ff', PLAIN = '#9ba1ab';

/** A file shows the mark of what is in it. */
function markOf(n: ViewNode, marks: Marks | null): Mark {
  const inside = Object.entries(marks?.ids ?? {}).filter(([id]) => id === n.id || (n.kind === 'file' && id.startsWith(`${n.id}#`))).map(([, m]) => m);
  return inside.includes('changed') ? 'changed' : inside[0];
}

const KINDS: [NodeKind, string][] = [['function', 'Functions'], ['class', 'Classes'], ['interface', 'Interfaces'], ['type', 'Types'], ['constant', 'Constants'], ['test', 'Tests']];

/** The folder that gives a file its color. A repository that is all in one folder is split one level deeper. */
function groupsOf(nodes: ViewNode[]) {
  const dirs = nodes.filter((n) => n.kind !== 'unresolved').map((n) => n.path.split('/').slice(0, -1));
  let depth = 0;
  while (dirs.length && dirs.every((d) => d.length > depth + 1 && d[depth] === dirs[0][depth])) depth++;
  const of = (path: string) => path.split('/').slice(0, -1).slice(0, depth + 1).join('/') || 'top level';
  const sizes = new Map<string, number>();
  for (const n of nodes) sizes.set(of(n.path), (sizes.get(of(n.path)) ?? 0) + 1);
  return { of, names: [...sizes].sort((a, b) => b[1] - a[1]).map(([name]) => name) };
}

type Props = { marks: Marks | null; onClear(): void };

/** The code as a sky of files: size is how connected one is, color is its folder, distance is how related two are. */
export function GraphView({ marks, onClear }: Props) {
  const [status, setStatus] = useState<GraphStatus | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState<string[]>([]);
  const [focus, setFocus] = useState('');
  const [kind, setKind] = useState<NodeKind | ''>('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<GraphNode[] | null>(null);
  const [selected, setSelected] = useState('');
  const [off, setOff] = useState<string[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const { run, error } = useAction();
  const canvas = useRef<HTMLCanvasElement>(null);
  // Everything the drawing loop reads. It changes many times a second, so it stays outside React.
  const sky = useRef({
    stars: [] as Star[], threads: [] as Thread[], near: new Map<string, Set<string>>(), sim: null as Simulation<Star, undefined> | null,
    k: 1, x: 0, y: 0, to: null as { k: number; x: number; y: number } | null, over: '', selected: '', dim: 0, lit: new Set<string>(), off: [] as string[], since: 0, frame: 0, fit: true,
  }).current;

  useEffect(() => {
    void run(async () => setStatus(await post('graph/refresh')));
    const timer = setInterval(() => { get<GraphStatus>('graph').then(setStatus, () => { /* the header already says Orvyn is gone */ }); }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Opens just the files that hold the marked code.
  useEffect(() => {
    if (!marks) return;
    setFocus(''); setKind(''); setSearch(''); setSelected('');
    setOpen([...new Set(Object.keys(marks.ids).map((id) => id.split('#')[0]))]);
  }, [marks]);

  const readable = !!status?.revision && status.files > 0;
  useEffect(() => {
    if (!readable) return setView(null);
    let old = false;
    void run(async () => {
      const next = await post<View>('graph/view', { open, focus, kind, files: true }).catch((e) => { if (focus) setFocus(''); throw e; }); // it may be gone after a landing
      if (!old) { arrange(next); setView(next); }
    });
    return () => { old = true; };
  }, [open, focus, kind, marks, status?.revision, readable]);

  /** Puts the answer in the sky. What was there keeps its place; what is new starts at the file it came out of. */
  function arrange(next: View) {
    const nodes = new Map<string, ViewNode>(next.nodes.map((n) => [n.id, n]));
    const pairs = next.edges.map((e) => ({ from: e.from, to: e.to, inside: false }));
    // An opened file stays, with what it holds around it.
    if (!focus) for (const n of next.nodes) if (n.kind !== 'file' && n.kind !== 'folder' && n.kind !== 'unresolved') {
      if (!nodes.has(n.path)) nodes.set(n.path, { ...n, id: n.path, kind: 'file', name: n.path.split('/').at(-1)!, line: 1 });
      pairs.push({ from: n.path, to: n.id, inside: true });
    }
    const { of, names } = groupsOf([...nodes.values()]);
    const before = new Map(sky.stars.map((s) => [s.id, s]));
    const near = new Map<string, Set<string>>();
    for (const { from, to } of pairs) for (const [a, b] of [[from, to], [to, from]]) near.set(a, (near.get(a) ?? new Set()).add(b));
    const stars = [...nodes.values()].map((n, i): Star => {
      const at = before.get(n.id) ?? before.get(n.path), turn = i * 2.4;
      const group = of(n.path), color = PALETTE[names.indexOf(group)] ?? PLAIN;
      return {
        ...n, group, color, mark: markOf(n, marks),
        x: at ? at.x + Math.cos(turn) * 8 : Math.cos(turn) * 6 * Math.sqrt(i), y: at ? at.y + Math.sin(turn) * 8 : Math.sin(turn) * 6 * Math.sqrt(i),
        r: (n.kind === 'file' || n.kind === 'folder' ? 3.2 : 2) + Math.min(12, Math.sqrt(near.get(n.id)?.size ?? 0) * 1.4) * (n.id === focus ? 1.4 : 1),
      };
    });
    const byId = new Map(stars.map((s) => [s.id, s]));
    const threads = pairs.map((p): Thread => ({ source: byId.get(p.from)!, target: byId.get(p.to)!, inside: p.inside })).filter((t) => t.source && t.target);
    sky.sim?.stop();
    sky.fit ||= before.size === 0 || !!focus || stars.length < before.size / 2;
    Object.assign(sky, { stars, threads, near, since: performance.now() });
    const calm = Math.min(1, 220 / Math.max(1, stars.length));
    sky.sim = forceSimulation(stars)
      .force('link', forceLink<Star, Thread>(threads).distance((t) => (t.inside ? 16 : 40) + t.source.r + t.target.r).strength((t) => (t.inside ? 0.7 : 0.9 / Math.min(near.get(t.source.id)!.size, near.get(t.target.id)!.size))))
      .force('charge', forceManyBody<Star>().strength((s) => -46 - s.r * 15).distanceMax(520))
      .force('collide', forceCollide<Star>((s) => s.r + 3))
      .force('x', forceX(0).strength(0.05 + 0.03 * calm)).force('y', forceY(0).strength(0.07 + 0.04 * calm))
      .stop();
    // Settled out of sight for a moment, so it opens as a shape that unfolds, not as a burst.
    sky.sim.tick(before.size ? 0 : 12);
    if (!moves()) sky.sim.tick(260).alpha(0);
    setGroups(names.slice(0, PALETTE.length));
    wake();
  }

  function fitView() {
    const el = canvas.current;
    if (!el || !sky.stars.length) return;
    const xs = sky.stars.map((s) => s.x).sort((a, b) => a - b), ys = sky.stars.map((s) => s.y).sort((a, b) => a - b);
    const cut = Math.floor(xs.length * 0.01); // a few strays must not make everything small
    const [l, r, t, b] = [xs[cut], xs[xs.length - 1 - cut], ys[cut], ys[ys.length - 1 - cut]];
    const k = Math.min(2.4, (el.clientWidth - 120) / Math.max(60, r - l), (el.clientHeight - 170) / Math.max(60, b - t));
    return { k, x: el.clientWidth / 2 - ((l + r) / 2) * k, y: el.clientHeight / 2 + 14 - ((t + b) / 2) * k };
  }
  function zoom(by: number, cx = canvas.current!.clientWidth / 2, cy = canvas.current!.clientHeight / 2, smooth = false) {
    const from = sky.to ?? sky, k = Math.min(6, Math.max(0.08, from.k * by));
    const next = { k, x: cx - ((cx - from.x) / from.k) * k, y: cy - ((cy - from.y) / from.k) * k };
    sky.fit = false;
    if (smooth && moves()) sky.to = next; else { sky.to = null; Object.assign(sky, next); }
    wake();
  }

  function draw() {
    const el = canvas.current!, c = el.getContext('2d')!, ratio = devicePixelRatio || 1;
    const w = el.clientWidth, h = el.clientHeight;
    if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) { el.width = Math.round(w * ratio); el.height = Math.round(h * ratio); }
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, h);
    const { k, x, y, dim, lit } = sky, hid = (s: Star) => sky.off.includes(s.group);
    const ink = (s: Star) => (s.mark === 'changed' ? CHANGED : s.mark === 'affected' ? AFFECTED : s.kind === 'unresolved' ? '#6b7079' : marks && s.kind === 'file' ? PLAIN : s.color);
    const strong = (s: Star) => (marks ? !!s.mark : lit.has(s.id));
    const faded = marks ? 0.72 : dim;
    c.save(); c.translate(x, y); c.scale(k, k);
    c.lineWidth = Math.max(0.5, 0.9 / k);
    for (const t of sky.threads) {
      if (hid(t.source) || hid(t.target)) continue;
      const on = dim > 0.01 && (t.source.id === (sky.over || sky.selected) || t.target.id === (sky.over || sky.selected));
      c.globalAlpha = on ? 0.35 + 0.5 * dim : 0.26 * (1 - faded * 0.8);
      c.strokeStyle = on ? ink(t.source.id === (sky.over || sky.selected) ? t.target : t.source) : '#8d94a0';
      c.beginPath(); c.moveTo(t.source.x, t.source.y); c.lineTo(t.target.x, t.target.y); c.stroke();
    }
    for (const s of sky.stars) {
      if (hid(s)) continue;
      const on = strong(s), alpha = on ? 1 : 1 - faded * 0.82, color = ink(s);
      if (s.r > 7 || (on && s.r > 4)) {
        const glow = c.createRadialGradient(s.x, s.y, s.r * 0.6, s.x, s.y, s.r * 3);
        glow.addColorStop(0, color); glow.addColorStop(1, 'transparent');
        c.globalAlpha = 0.28 * alpha; c.fillStyle = glow; c.beginPath(); c.arc(s.x, s.y, s.r * 3, 0, 7); c.fill();
      }
      c.globalAlpha = alpha; c.fillStyle = color;
      c.beginPath(); c.arc(s.x, s.y, s.r, 0, 7);
      if (s.kind === 'unresolved') { c.strokeStyle = color; c.stroke(); } else c.fill();
      if (s.id === sky.selected || s.id === sky.over) { c.globalAlpha = 1; c.strokeStyle = '#f4f2ec'; c.lineWidth = 1.6 / k; c.beginPath(); c.arc(s.x, s.y, s.r + 3.5 / k, 0, 7); c.stroke(); c.lineWidth = Math.max(0.5, 0.9 / k); }
      if (s.mark && moves()) { // the change goes out from what changed to what it reaches
        const age = (performance.now() - sky.since - (s.mark === 'affected' ? 500 : 0)) / 1100;
        if (age > 0 && age < 1) { c.globalAlpha = 1 - age; c.strokeStyle = color; c.lineWidth = 2 / k; c.beginPath(); c.arc(s.x, s.y, s.r + (age * 34) / k, 0, 7); c.stroke(); c.lineWidth = Math.max(0.5, 0.9 / k); }
      }
    }
    c.restore();
    // Names come in as you move closer, the most connected ones first. A name never covers another.
    c.textAlign = 'center'; c.textBaseline = 'top';
    const taken: [number, number, number, number][] = [];
    const named = sky.stars.filter((s) => !hid(s)).sort((a, b) => Number(strong(b)) - Number(strong(a)) || b.r - a.r);
    for (const s of named) {
      const on = strong(s), first = s.id === sky.over || s.id === sky.selected;
      const show = first ? 1 : on ? Math.min(1, 0.5 + k) : Math.min(1, Math.max(0, (s.r * k - 6.5) / 5));
      if (show <= 0.03) continue;
      const px = x + s.x * k, py = y + (s.y + s.r) * k + 5;
      if (px < -80 || px > w + 80 || py < -20 || py > h + 20) continue;
      const size = Math.min(16, 11 + s.r * k * 0.13);
      c.font = `${first ? 600 : 450} ${first ? Math.max(13, size) : size}px "Host Grotesk Variable", system-ui, sans-serif`;
      const half = c.measureText(s.name).width / 2 + 3, box: [number, number, number, number] = [px - half, py, px + half, py + size + 2];
      if (!first && taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      c.globalAlpha = show * (on ? 1 : 1 - faded * 0.85);
      c.lineJoin = 'round'; c.lineWidth = 4; c.strokeStyle = '#141619'; c.strokeText(s.name, px, py);
      c.fillStyle = first ? '#f4f2ec' : '#c9ccd2'; c.fillText(s.name, px, py);
    }
    c.globalAlpha = 1;
  }

  /** Draws until everything has come to rest, then stops until something moves again. */
  function wake() {
    if (sky.frame) return;
    const step = () => {
      sky.frame = 0;
      if (!canvas.current) return;
      const { sim } = sky;
      const moving = !!sim && sim.alpha() > sim.alphaMin();
      if (moving) sim.tick();
      const target = sky.fit ? fitView() : sky.to;
      let gliding = false;
      if (target) {
        const pace = moves() && (sky.to || performance.now() - sky.since > 300) ? 0.14 : 1;
        for (const key of ['k', 'x', 'y'] as const) sky[key] += (target[key] - sky[key]) * pace;
        gliding = Math.abs(target.x - sky.x) + Math.abs(target.y - sky.y) > 0.4 || Math.abs(target.k - sky.k) > 0.002;
        if (!gliding && !sky.fit) sky.to = null;
      }
      const center = sky.over || sky.selected;
      if (center) sky.lit = new Set([center, ...(sky.near.get(center) ?? [])]);
      const want = center ? 1 : 0;
      sky.dim += (want - sky.dim) * (moves() ? 0.18 : 1);
      if (Math.abs(want - sky.dim) < 0.01) { sky.dim = want; if (!want) sky.lit = new Set(); }
      draw();
      if (moving || gliding || sky.dim !== want || (marks && performance.now() - sky.since < 1800)) sky.frame = requestAnimationFrame(step);
    };
    sky.frame = requestAnimationFrame(step);
  }
  useEffect(() => {
    const el = canvas.current!;
    const size = new ResizeObserver(wake);
    size.observe(el);
    // Not React's onWheel, which may not stop the page from zooming.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.deltaMode || Math.abs(e.deltaY) > 40 || !e.shiftKey) zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0022)), e.clientX - r.x, e.clientY - r.y);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    void document.fonts.ready.then(wake);
    return () => { size.disconnect(); el.removeEventListener('wheel', wheel); cancelAnimationFrame(sky.frame); sky.frame = 0; sky.sim?.stop(); };
  }, []);
  useEffect(() => { sky.selected = selected; sky.off = off; wake(); }, [selected, off, view]);

  useEffect(() => {
    if (!search.trim()) return setResults(null);
    let old = false;
    const timer = setTimeout(() => run(async () => { const found = await post<Found>('graph/search', { search, kind }); if (!old) setResults(found.nodes); }), 150);
    return () => { old = true; clearTimeout(timer); };
  }, [search, kind, status?.revision]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { if (search) setSearch(''); else if (selected) setSelected(''); else setFocus(''); } };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [search, selected]);

  /** Moves to a node that is in view, or else shows what is around it. */
  const show = (id: string) => {
    setSearch('');
    setSelected(id);
    const star = sky.stars.find((s) => s.id === id), el = canvas.current!;
    if (!star || focus) return setFocus(id);
    const k = Math.max(sky.k, 1.5);
    sky.fit = false;
    sky.to = { k, x: (el.clientWidth - (el.clientWidth > 900 ? 400 : 0)) / 2 - star.x * k, y: el.clientHeight / 2 - star.y * k };
    wake();
  };

  // --- pointer: drag a node or the sky, pinch with two fingers, click to open ---
  const touch = useRef({ at: new Map<number, { x: number; y: number }>(), star: null as Star | null, moved: 0 }).current;
  const under = (px: number, py: number) => {
    const gx = (px - sky.x) / sky.k, gy = (py - sky.y) / sky.k;
    let best: Star | null = null, reach = Infinity;
    for (const s of sky.stars) {
      const d = Math.hypot(s.x - gx, s.y - gy) - s.r;
      if (d < 7 / sky.k && d < reach && !sky.off.includes(s.group)) { best = s; reach = d; }
    }
    return best;
  };
  const pointer = (e: PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.x, y: e.clientY - r.y }; };
  const down = (e: PointerEvent) => {
    canvas.current!.setPointerCapture(e.pointerId);
    const p = pointer(e);
    touch.at.set(e.pointerId, p);
    if (touch.at.size > 1) { if (touch.star) touch.star.fx = touch.star.fy = null; touch.star = null; touch.moved = 99; return; }
    touch.moved = 0;
    touch.star = under(p.x, p.y);
  };
  const move = (e: PointerEvent) => {
    const p = pointer(e), was = touch.at.get(e.pointerId);
    if (!was) {
      const over = under(p.x, p.y)?.id ?? '';
      canvas.current!.style.cursor = over ? 'pointer' : '';
      if (over !== sky.over) { sky.over = over; wake(); }
      return;
    }
    touch.moved += Math.abs(p.x - was.x) + Math.abs(p.y - was.y);
    const other = [...touch.at].find(([id]) => id !== e.pointerId)?.[1];
    touch.at.set(e.pointerId, p);
    if (other) return zoom(Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(was.x - other.x, was.y - other.y)), (p.x + other.x) / 2, (p.y + other.y) / 2);
    if (touch.moved < 4) return;
    if (touch.star) {
      sky.fit = false;
      sky.over = touch.star.id;
      touch.star.fx = (p.x - sky.x) / sky.k; touch.star.fy = (p.y - sky.y) / sky.k;
      sky.sim?.alphaTarget(0.25).alpha(Math.max(0.25, sky.sim.alpha()));
    } else { sky.fit = false; sky.to = null; sky.x += p.x - was.x; sky.y += p.y - was.y; }
    wake();
  };
  const up = (e: PointerEvent) => {
    touch.at.delete(e.pointerId);
    const { star } = touch;
    if (star && touch.moved >= 4) { star.fx = star.fy = null; sky.sim?.alphaTarget(0); wake(); }
    else if (e.type === 'pointerup' && touch.moved < 4) {
      if (star && star.kind !== 'unresolved') setSelected(star.id);
      else setSelected('');
    }
    touch.star = null;
  };
  const leave = () => { sky.over = ''; wake(); };

  const indexing = status?.state === 'indexing';
  const file = selected.split('#')[0];
  return (
    <main className="graph stage">
      <canvas ref={canvas} aria-hidden="true" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={leave}
        onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(), s = under(e.clientX - r.x, e.clientY - r.y); if (s?.kind === 'file' && !focus) setOpen((o) => (o.includes(s.id) ? o.filter((x) => x !== s.id) : [...o, s.id])); }} />
      {/* The same graph for the keyboard and screen readers. */}
      <ul className="graph-list" aria-label="Files and symbols">
        {view?.nodes.filter((n) => n.kind !== 'unresolved').map((n) => (
          <li key={n.id}><button onFocus={() => { sky.over = n.id; wake(); }} onBlur={leave} onClick={() => show(n.id)}>{n.name}, {n.kind}</button></li>
        ))}
      </ul>
      <div className="over">
        <div className="find">
          <input type="search" aria-label="Search the code" placeholder="Find a file, function or type" value={search} onChange={(e) => setSearch(e.target.value)} spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Enter' && results?.[0]) show(results[0].id); }} />
          {results && <ul className="results" aria-label="Search results">
            {results.map((n) => <li key={n.id}><Pick node={n} onPick={show} /></li>)}
            {!results.length && <li><p className="muted">Nothing matches.</p></li>}
          </ul>}
        </div>
        <select aria-label="Show" value={kind} onChange={(e) => setKind(e.target.value as NodeKind | '')}><option value="">Everything</option>{KINDS.map(([k, name]) => <option key={k} value={k}>Files with {name.toLowerCase()}</option>)}</select>
        {focus && <button onClick={() => { sky.fit = true; setFocus(''); }}>Around {focus.includes('#') ? focus.slice(focus.indexOf('#') + 1) : focus.split('/').at(-1)} <X /></button>}
        {!focus && open.length > 0 && !marks && <button onClick={() => setOpen([])}>Close {plural(open.length, 'file')} <X /></button>}
        {marks && <button className="marked" aria-label={`Stop marking ${marks.title}`} onClick={() => { onClear(); setOpen([]); }}>What {marks.title} <i data-mark="changed" /> changes and <i data-mark="affected" /> reaches <X /></button>}
      </div>
      <div className="groups" role="group" aria-label="Folders">
        {groups.length > 1 && groups.map((g, i) => (
          <button className="quiet" key={g} aria-pressed={!off.includes(g)} title={off.includes(g) ? 'Show this folder' : 'Hide this folder'} onClick={() => setOff((o) => (o.includes(g) ? o.filter((x) => x !== g) : [...o, g]))}>
            <i style={{ background: PALETTE[i] }} />{g}
          </button>
        ))}
      </div>
      <div className="graph-zoom">
        <button aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1.5, undefined, undefined, true)}><Plus /></button>
        <button aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1 / 1.5, undefined, undefined, true)}><Minus /></button>
        <button aria-label="Show everything" title="Show everything" onClick={() => { sky.fit = true; wake(); }}><Maximize2 /></button>
      </div>
      <p className="graph-status muted" role="status">
        {indexing ? status.detail : status?.state === 'failed' ? '' : readable && <>{view && view.total > view.nodes.length ? `Showing ${view.nodes.length.toLocaleString('en-US')} of ${plural(view.total, 'file')}` : plural(status.files, 'file')} at <span className="code">{status.revision!.slice(0, 7)}</span></>}
        <button className="quiet" disabled={indexing} onClick={() => run(async () => setStatus(await post('graph/rebuild')))}>Read again</button>
      </p>
      {status?.state === 'failed' && <p className="banner" role="alert">The code could not be read: {status.detail}</p>}
      {error}
      {!readable && status && status.state !== 'failed' && <div className="empty"><p>{status.detail || 'There is no code graph yet.'}{status.state === 'unsupported' && ' Agents still work here, without context from Orvyn.'}</p></div>}
      {view && view.nodes.length === 0 && <div className="empty"><p>Nothing of this kind here.</p></div>}
      {selected && <aside className="panel" aria-label="Code details" key={selected}>
        <Details key={`${selected} ${status?.revision}`} id={selected} focused={focus === selected} opened={open.includes(file)} onPick={show} onFocus={() => { sky.fit = true; setFocus(selected); }}
          onOpen={selected === file && !focus ? () => setOpen((o) => (o.includes(file) ? o.filter((x) => x !== file) : [...o, file])) : undefined} />
        <button className="close quiet" onClick={() => setSelected('')} aria-label="Close panel"><X /></button>
      </aside>}
    </main>
  );
}

const Pick = ({ node: n, note, onPick }: { node: GraphNode; note?: string; onPick(id: string): void }) => (
  <button className="pick" onClick={() => onPick(n.id)}><strong>{n.name}</strong> <span className="muted">{note ?? n.kind}</span><br /><span className="code muted">{n.file}:{n.line}</span></button>
);

const TITLES: Record<EdgeKind, [string, string]> = {
  calls: ['Called by', 'Calls'], tests: ['Tested by', 'Tests'], requests: ['Requested by', 'Requests'], listens: ['Heard by', 'Listens to'], 'by-hand': ['Linked from, added by you', 'Linked to, added by you'], uses: ['Used by', 'Uses'], 'uses-type': ['Used as a type by', 'Uses the types'],
  extends: ['Extended by', 'Extends'], implements: ['Implemented by', 'Implements'], imports: ['Imported by', 'Imports'],
};

function Details({ id, focused, opened, onPick, onFocus, onOpen }: { id: string; focused: boolean; opened: boolean; onPick(id: string): void; onFocus(): void; onOpen?(): void }) {
  const [found, setFound] = useState<NodeDetails | null>(null);
  const loading = useAction();
  useEffect(() => { void loading.run(async () => setFound(await post('graph/node', { id }))); }, []);
  if (!found) return <div className="scroll">{loading.error || <p className="muted">Loading</p>}</div>;
  const { node: n, links } = found;
  const groups = Map.groupBy(links.filter((l) => l.node), (l) => TITLES[l.kind][l.direction === 'in' ? 0 : 1]);
  const lost = links.filter((l) => !l.resolved);
  return (
    <>
      <section className="head pad">
        <h2>{n.name}</h2>
        <p className="muted">{n.exported || n.kind === 'test' ? n.kind : `${n.kind}, not exported`}</p>
        <p className="code">{n.file}:{n.line}</p>
        {n.doc && <p>{n.doc}</p>}
        <div className="row">{!focused && <button onClick={onFocus}>Only what touches it</button>}{onOpen && <button onClick={onOpen}>{opened ? 'Close the file' : 'Open the file'}</button>}</div>
      </section>
      <div className="scroll">
        {found.declares.length > 0 && <div><h3>Contains</h3>{found.declares.map((d) => <Pick key={d.id} node={d} onPick={onPick} />)}</div>}
        {[...groups].map(([title, all]) => <div key={title}><h3>{title}</h3>{all.map((l: Link, i) => <Pick key={i} node={l.node!} onPick={onPick} />)}</div>)}
        {lost.length > 0 && <div><h3>Unresolved</h3><p className="muted">The compiler cannot tell where these lead.</p>{lost.map((l, i) => <p key={i} className="code">{l.text} <span className="muted">{l.file}:{l.line}</span></p>)}</div>}
        {found.more > 0 && <p className="muted">{found.more} more links are not listed.</p>}
        {!links.length && !found.declares.length && <p className="muted">Nothing in this repository touches it.</p>}
        <div><h3>Source</h3><pre className="listing" tabIndex={0} aria-label="Source">{found.source.split('\n').map((l, i) => <span key={i}><i>{n.line + i}</i>{l}{'\n'}</span>)}</pre></div>
      </div>
    </>
  );
}
