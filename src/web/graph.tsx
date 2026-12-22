import dagre from '@dagrejs/dagre';
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useNodesState, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { EdgeKind, Found, GraphNode, GraphStatus, Link, NodeDetails, NodeKind, View, ViewNode } from '../shared/graph.ts';
import { get, post } from './api.ts';
import type { Marks } from './impact.tsx';
import { nearest } from './move.ts';
import { useAction } from './panels.tsx';

type Mark = 'changed' | 'affected' | undefined;
type BoxNode = Node<{ node: ViewNode; mark: Mark }, 'box'>;
const WIDTH = 210, HEIGHT = 48;

const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
const about = (n: ViewNode) => [
  n.kind === 'folder' ? plural(n.files, 'file') : n.kind === 'file' ? n.path : n.kind === 'unresolved' ? `unresolved, ${n.path}:${n.line}` : `${n.kind}, ${n.path}:${n.line}`,
  n.kind !== 'unresolved' && n.unresolved > 0 && `${n.unresolved} unresolved`,
].filter(Boolean).join(', ');

/** A closed folder or file shows the mark of what is in it. */
function markOf(n: ViewNode, marks: Marks | null): Mark {
  const inside = Object.entries(marks?.ids ?? {}).filter(([id]) => id === n.id || (n.kind === 'folder' ? id.startsWith(n.id) : id.startsWith(`${n.id}#`))).map(([, m]) => m);
  return inside.includes('changed') ? 'changed' : inside[0];
}

function Box({ data: { node: n, mark } }: NodeProps<BoxNode>) {
  return (
    <div className="box" data-kind={n.kind} data-mark={mark} title={`${n.kind === 'folder' ? n.path : n.name}\n${about(n)}`}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <p>{mark && <span className="mark">{mark}</span>}{n.name}{n.kind === 'folder' && '/'}</p><p className="muted">{about(n)}</p>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}
const nodeTypes = { box: Box };

/** Linked boxes are layered left to right. The rest would only stretch that, so they go in a block below. */
function arrange(view: View, marks: Marks | null): BoxNode[] {
  const g = new dagre.graphlib.Graph().setGraph({ rankdir: 'LR', nodesep: 14, ranksep: 90 }).setDefaultEdgeLabel(() => ({}));
  const linked = new Set(view.edges.flatMap((e) => [e.from, e.to]));
  for (const id of linked) g.setNode(id, { width: WIDTH, height: HEIGHT });
  for (const e of view.edges) g.setEdge(e.from, e.to);
  dagre.layout(g);
  const bottom = Math.max(0, ...[...linked].map((id) => g.node(id).y + HEIGHT));
  const loose = view.nodes.filter((n) => !linked.has(n.id));
  const columns = Math.max(4, Math.ceil(Math.sqrt(loose.length / 2)));
  return view.nodes.map((node) => {
    const mark = markOf(node, marks);
    const i = loose.indexOf(node), at = g.node(node.id);
    const position = i < 0 ? { x: at.x - WIDTH / 2, y: at.y - HEIGHT / 2 } : { x: (i % columns) * (WIDTH + 24), y: bottom + Math.floor(i / columns) * (HEIGHT + 18) };
    return { id: node.id, type: 'box', position, width: WIDTH, height: HEIGHT, data: { node, mark }, ariaLabel: `${node.name}, ${mark ? `${mark}, ` : ''}${node.kind === 'folder' ? 'folder, ' : ''}${about(node)}` };
  });
}

/** Place the focal symbol first, then fill successively wider rings. */
function radial(nodes:BoxNode[],center:string){
 const ordered=nodes.slice().sort((a,b)=>Number(b.id===center)-Number(a.id===center))
 let ring=1,first=1
 return ordered.map((node,i)=>{
 if(!i)return {...node,position:{x:0,y:0}}
 if(i-first>=6*ring){first+=6*ring;ring++}
 const angle=2*Math.PI*(i-first)/Math.min(ordered.length-first,6*ring)
 return {...node,position:{x:Math.cos(angle)*ring*280,y:Math.sin(angle)*ring*105}}
 })
}

const KINDS: [NodeKind, string][] = [['function', 'Functions'], ['class', 'Classes'], ['interface', 'Interfaces'], ['type', 'Types'], ['constant', 'Constants'], ['test', 'Tests']];

type Props = { covered: boolean; marks: Marks | null; onClear(): void; onSelect(): void };

function Canvas({ covered, marks, onClear, onSelect }: Props) {
  const [status, setStatus] = useState<GraphStatus | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState<string[]>([]);
  const [focus, setFocus] = useState('');
  const [layout,setLayout]=useState<'Architecture'|'Dependencies'>('Architecture')
  const [kind, setKind] = useState<NodeKind | ''>('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<GraphNode[] | null>(null);
  const [selected, setSelected] = useState('');
  const [nodes, setNodes, onNodesChange] = useNodesState<BoxNode>([]);
  const { run, error } = useAction();
  const flow = useReactFlow();
  const canvas = useRef<HTMLDivElement>(null);
  const opened = useRef(''); // by keyboard: the box that had the focus is replaced by what is in it

  useEffect(() => {
    void run(async () => setStatus(await post('graph/refresh')));
    const timer = setInterval(() => { get<GraphStatus>('graph').then(setStatus, () => { /* the header already says Orvyn is gone */ }); }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Opens just what holds the marked code.
  useEffect(() => {
    if (!marks) return;
    const files = new Set(Object.keys(marks.ids).map((id) => id.split('#')[0]));
    setFocus(''); setKind(''); setSearch(''); setSelected('');
    setOpen([...new Set([...files].flatMap((f) => f.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/') + (i < parts.length - 1 ? '/' : ''))))]);
  }, [marks]);

  const readable = !!status?.revision && status.files > 0;
  useEffect(() => {
    if (!readable) return setView(null);
    let old = false;
    void run(async () => {
      const next = await post<View>('graph/view', { open, focus, kind }).catch((e) => { if (focus) setFocus(''); throw e; }); // it may be gone after a landing
      if (old) return;
      setView(next); const arranged=arrange(next,marks)
      setNodes(layout==='Architecture'? radial(arranged,focus||arranged.find(n=>n.data.mark==='changed')?.id||''):arranged);
      setTimeout(() => {
        void flow.fitView({ maxZoom: 1, padding: '24px', duration: matchMedia("(prefers-reduced-motion: reduce)").matches?0:200 });
        const inside = opened.current && next.nodes.find((n) => n.id.startsWith(opened.current));
        if (inside) focusBox(inside.id);
        opened.current = '';
      }, 60);
    });
    return () => { old = true; };
  }, [layout,open, focus, kind, marks, status?.revision, readable]);
  useEffect(() => { setTimeout(() => flow.fitView({ maxZoom: 1, padding: '24px', duration: matchMedia("(prefers-reduced-motion: reduce)").matches?0:200 }), 60); }, [covered || !selected]);
  useEffect(() => { setNodes((all) => all.map((n) => ({ ...n, selected: n.id === selected }))); }, [selected, view]);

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

  const select = (id: string) => { setSelected(id); onSelect(); };
  const show = (id: string) => { setFocus(id); setSearch(''); select(id); };
  const act = (n: ViewNode) => {
    if (n.kind === 'unresolved') return;
    if (n.kind !== 'folder') select(n.id);
    if (!focus && (n.kind === 'folder' || n.kind === 'file')) setOpen((o) => [...o, n.id]);
  };
  const focusBox = (id: string) => canvas.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)?.focus();
  const onKey = (e: KeyboardEvent) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('.react-flow__node')?.dataset.id;
    const here = nodes.find((n) => n.id === id);
    if (!here) return;
    if (e.key === 'Enter') { opened.current = here.id; return act(here.data.node); }
    if (e.key.startsWith('Arrow')) e.preventDefault();
    const next = nearest(nodes, here, e.key);
    if (next) focusBox(next);
  };

  const edges: Edge[] = (view?.edges ?? []).map((e) => {
    const lost = e.to.startsWith('?');
    return { id: `${e.from}\0${e.to}`, source: e.from, target: e.to, label: focus ? (lost ? 'unresolved' : e.kinds.join(', ').replaceAll('-', ' ')) : String(e.count), markerEnd: { type: MarkerType.ArrowClosed }, style: lost ? { strokeDasharray: '5 4' } : undefined, focusable: false };
  });
  const indexing = status?.state === 'indexing';

  return (
    <>
      <main className="desk graph">
        <div className="tools">
          <strong>Knowledge graph</strong>
          {(['Architecture','Dependencies'] as const).map(mode=><button key={mode} aria-pressed={layout===mode} onClick={()=>setLayout(mode)}>{mode}</button>)}
          <input type="search" aria-label="Search the code" placeholder="Search the code" value={search} onChange={(e) => setSearch(e.target.value)} spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Enter' && results?.[0]) show(results[0].id); }} />
          {results && <ul className="results" aria-label="Search results">
            {results.map((n) => <li key={n.id}><Pick node={n} onPick={show} /></li>)}
            {!results.length && <li><p className="muted">Nothing matches.</p></li>}
          </ul>}
          <select aria-label="Show" value={kind} onChange={(e) => setKind(e.target.value as NodeKind | '')}><option value="">Everything</option>{KINDS.map(([k, name]) => <option key={k} value={k}>{name}</option>)}</select>
          {focus ? <><span>Around <span className="code">{focus}</span></span><button onClick={() => setFocus('')}>Back to folders</button></>
            : open.map((id) => <button key={id} className="crumb" aria-label={`Close ${id}`} onClick={() => setOpen((o) => o.filter((x) => x !== id && !(id.endsWith('/') && x.startsWith(id))))}>{id} ×</button>)}
          {marks && <button className="crumb" aria-label={`Stop marking ${marks.title}`} onClick={onClear}>marks for {marks.title} ×</button>}
          <span className="grow" />
          <span className="muted" role="status">{indexing ? status.detail : status?.state === 'failed' ? '' : readable && <>{plural(status.files, 'file')} at <span className="code">{status.revision!.slice(0, 7)}</span>, {status.unresolved.toLocaleString('en-US')} unresolved</>}</span>
          <button disabled={indexing} onClick={() => run(async () => setStatus(await post('graph/rebuild')))}>Rebuild</button>
        </div>
        {status?.state === 'failed' && <p className="banner" role="alert">The code could not be read: {status.detail}</p>}
        {error}
        <div className="split">
        <section className="scroll index"><h3>Knowledge index</h3>
        {status&&<small>{status.state} · {status.files} files</small>}
        {nodes.map(({data:{node:n,mark}})=><button className="pick" key={n.id} disabled={n.kind==='unresolved'} aria-pressed={n.id===selected} title={about(n)} onClick={()=>act(n)}>{n.name}<small>{mark||n.kind}</small></button>)}</section>
        <div className="canvas" ref={canvas} onKeyDown={onKey}>
          {readable && <ReactFlow
            className="light" nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
            nodesConnectable={false} deleteKeyCode={null} disableKeyboardA11y minZoom={0.1} maxZoom={1.5} onNodeClick={(_, n) => act(n.data.node)}
          >
            <Background gap={24} size={1.5} />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>}
          {!readable && status && status.state !== 'failed' && <div className="empty"><p>{status.detail || 'There is no code graph yet.'}{status.state === 'unsupported' && ' Agents still work here, without context from Orvyn.'}</p></div>}
          {view && view.nodes.length === 0 && <div className="empty"><p>Nothing of this kind here.</p></div>}
          {view && view.total > view.nodes.length && <p className="capped">Showing {view.nodes.length} of {view.total.toLocaleString('en-US')}. Search to find the rest.</p>}
        </div>
      </div></main>
      {selected && !covered && <aside className="panel" aria-label="Code details">
        <Details key={`${selected} ${status?.revision}`} id={selected} focused={focus === selected} onPick={show} />
        <button className="close quiet" onClick={() => setSelected('')} aria-label="Close panel">Close</button>
      </aside>}
    </>
  );
}

const Pick = ({ node: n, note, onPick }: { node: GraphNode; note?: string; onPick(id: string): void }) => (
  <button className="pick" onClick={() => onPick(n.id)}><strong>{n.name}</strong> <span className="muted">{note ?? n.kind}</span><br /><span className="code muted">{n.file}:{n.line}</span></button>
);

const TITLES: Record<EdgeKind, [string, string]> = {
  calls: ['Called by', 'Calls'], tests: ['Tested by', 'Tests'], uses: ['Used by', 'Uses'], 'uses-type': ['Used as a type by', 'Uses the types'],
  extends: ['Extended by', 'Extends'], implements: ['Implemented by', 'Implements'], imports: ['Imported by', 'Imports'],
};

function Details({ id, focused, onPick }: { id: string; focused: boolean; onPick(id: string): void }) {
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
        {!focused && <div className="row"><button onClick={() => onPick(n.id)}>Show what touches it</button></div>}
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

/** The code as folders, files and symbols. It has its own flow, so it never moves the agents' canvas. */
export const GraphView = (props: Props) => <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
