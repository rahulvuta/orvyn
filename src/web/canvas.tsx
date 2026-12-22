import { keyOf, type LibraryState } from './sessions.tsx';
import type { SavedSession } from '../shared/sessions.ts';
import { Link2 } from 'lucide-react';
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  NodeResizeControl,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Node,
  type NodeProps,
  type Viewport,
} from '@xyflow/react';
import { useState, useRef, useEffect, createContext, useContext, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Maximize2,
  Plus,
  LayoutGrid,
  Network,
  Pencil,
  Grip,
  GitBranch,
  Inbox,
  CheckCheck,
  Activity,
  Pause,
  AlertTriangle,
} from 'lucide-react';
import type { Agent, State, LogEvent } from '../shared/types.ts';
import { label, type Label } from './App.tsx';
import { Inspector, NAMES } from './panels.tsx';
import { Mark, useSaved, type Preferences } from './ui.tsx';
import { Anchors, edgeTypes, edgesFrom } from './links.tsx';
import { plannedNodes, PlannedCard, teamEdges, teamOf, type PlannedNode } from './plans.tsx';
import { post } from './api.ts';
import { nearest } from './move.ts';

type Tab = { id: string; name: string; ids: string[] };
type Props = {
  library: LibraryState;
  browse(id?: string): void;
  state: State;
  live: LogEvent[];
  typing: Record<string, string>;
  needs: number;
  prefs: Preferences;
  focus(id: string): void;
  plan(id: number): void;
  add(manager: boolean): void;
  inbox(): void;
  git(): void;
  warn(s: string): void;
};
type Place = { x: number; y: number };
type Layout = {
  positions: Record<string, Place>;
  sizes: Record<string, { width: number; height: number }>;
  expanded: string[];
  folded: string[];
  camera?: Viewport;
};
type AgentNode = Node<{ agent: Agent; tag: Label; open: boolean; team: number; folded: boolean }, 'agent'>;
type ExternalNode = Node<{ session: SavedSession }, 'external'>;
type Item = AgentNode | PlannedNode | ExternalNode;
function External({ data: { session: s } }: NodeProps<ExternalNode>) {
  return (
    <div className="session external" title={s.title}>
      <div className="session-title">
        <Mark provider={s.provider} />
        <div className="grow">
          <strong>{s.title}</strong>
          <small>
            {s.origin} · {s.active ? 'Active' : 'Saved'}
          </small>
          <small>{new Date(s.updated).toLocaleString()}</small>
        </div>
        <Link2 size={16} />
      </div>
    </div>
  );
}
const Desk = createContext<
  Props & { toggle(id: string, field: 'expanded' | 'folded'): void; resize(id: string, width: number, height: number): void }
>(null!);
function Card({ data: { agent: a, tag, open, team, folded }, selected }: NodeProps<AgentNode>) {
  const { state, live, typing, toggle, focus, resize } = useContext(Desk);
  const small = useViewport().zoom < 0.52;
  return (
    <div className={'session column ' + (open ? 'expanded ' : '') + (small ? 'tiny' : '')} data-tone={tag.tone}>
      <div className="session-title" title={a.task}>
        <Mark provider={a.provider} />
        <div className="grow">
          <strong>
            <i className="dot" title={tag.text} />
            {a.name}
          </strong>
          <small>{open ? NAMES[a.provider] + ' · ' + a.role : a.task}</small>
          {!open && !small && (
            <small>
              {tag.text} · {a.role + ' · ' + a.activity}
            </small>
          )}
        </div>
        <button className="quiet nodrag" aria-label={'Focus ' + a.name} title="Focus chat" onClick={() => focus(a.id)}>
          <Maximize2 size={15} />
        </button>
        <button
          className="quiet nodrag"
          aria-label={(open ? 'Collapse ' : 'Expand ') + a.name}
          aria-expanded={open}
          onClick={() => toggle(a.id, 'expanded')}
        >
          {open ? <ChevronUp /> : <ChevronDown />}
        </button>
      </div>
      {team > 0 && !small && (
        <button className="card-team nodrag" onClick={() => toggle(a.id, 'folded')}>
          {folded ? 'Show' : 'Hide'} team · {team}
        </button>
      )}
      {open && !small && (
        <div className="column grow nodrag nowheel nopan">
          <Inspector
            embedded
            agent={a}
            label={tag}
            approvals={state.approvals.filter((p) => p.agentId === a.id)}
            changes={[]}
            live={live}
            typing={typing[a.id] ?? ''}
          />
        </div>
      )}
      {open && !small && selected && (
        <NodeResizeControl
          minWidth={340}
          minHeight={360}
          position="bottom-right"
          onResizeEnd={(_, p) => resize(a.id, p.width, p.height)}
        />
      )}
      <Anchors />
    </div>
  );
}
const nodeTypes = { external: External, agent: Card, planned: PlannedCard };
export function Canvas(props: Props) {
  const key = 'orvyn:' + props.state.project!.path;
  const [tabs, setTabs] = useSaved<Tab[]>(key + ':tabs', []);
  const [current, select] = useSaved(key + ':active', '');
  const tab = tabs.find((t) => t.id === current);
  const [draft, edit] = useState<Tab | null>(null);
  useEffect(() => {
    if (!draft) return;
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') edit(null);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [draft]);
  return (
    <div className="column grow">
      <div className="tabs">
        <div className="tabstrip">
          {[{ id: '', name: 'All Agents' }, ...tabs].map((t) => (
            <button className="tab" key={t.id} aria-pressed={t.id === (tab?.id ?? '')} onClick={() => select(t.id)}>
              {t.id ? <Network /> : <LayoutGrid />}
              {t.name}
            </button>
          ))}
        </div>
        {tab && (
          <button className="quiet" title="Edit view" onClick={() => edit(tab)}>
            <Pencil />
          </button>
        )}
        <button className="quiet" title="New view" onClick={() => edit({ id: crypto.randomUUID(), name: '', ids: [] })}>
          <Plus />
        </button>
        <span className="grow" />
        <button className="quiet" onClick={() => props.browse()}>
          <Link2 />
          Local sessions {props.library.loading ? '…' : props.library.all.length}
        </button>
        <button className="primary" onClick={() => props.add(false)}>
          <Plus />
          Add agent
        </button>
      </div>
      <ReactFlowProvider key={tab?.id ?? 'all'}>
        <Board {...props} storage={key + ':' + (tab?.id ?? 'all')} tab={tab} />
      </ReactFlowProvider>
      {draft && (
        <div className="shade">
          <form
            className="surface scroll modal"
            onSubmit={(e) => {
              e.preventDefault();
              setTabs([...tabs.filter((t) => t.id !== draft.id), draft]);
              select(draft.id);
              edit(null);
            }}
          >
            <h2>Canvas view</h2>
            <label>
              Name
              <input autoFocus required maxLength={36} value={draft.name} onChange={(e) => edit({ ...draft, name: e.target.value })} />
            </label>
            {props.state.agents.map((a) => (
              <label className="choice" key={a.id}>
                <input
                  type="checkbox"
                  checked={draft.ids.includes(a.id)}
                  onChange={(e) =>
                    edit({ ...draft, ids: e.target.checked ? [...draft.ids, a.id] : draft.ids.filter((x) => x !== a.id) })
                  }
                />
                {a.name}
              </label>
            ))}
            <div className="row">
              <button className="primary" disabled={!draft.name.trim()}>
                Save view
              </button>
              <button type="button" onClick={() => edit(null)}>
                Cancel
              </button>
              {draft.id === tab?.id && (
                <button
                  className="danger"
                  type="button"
                  onClick={() => {
                    setTabs(tabs.filter((t) => t.id !== draft.id));
                    select('');
                    edit(null);
                  }}
                >
                  Remove view
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
function Board(props: Props & { storage: string; tab?: Tab }) {
  const { state, tab, needs, prefs, focus, plan, add, inbox, git, warn } = props;
  const [layout, set] = useSaved<Layout>(props.storage, { positions: {}, sizes: {}, expanded: [], folded: [] });
  const [delivery, signal] = useState<LogEvent>();
  const latest = props.live.at(-1);
  const last = useRef(latest?.id ?? 0);
  useEffect(() => {
    if (!latest || latest.id <= last.current) return;
    const event = props.live.findLast(
      (e) => e.id > last.current && ((e.type === 'user' && e.data.fromId) || (e.type === 'review' && e.data.verdict)),
    );
    last.current = latest.id;
    if (event) signal(event);
  }, [latest]);
  const [selected, pick] = useState('');
  const [overview, show] = useSaved(props.storage + ':overview', true);
  const flow = useReactFlow<Item>();
  const desk = useRef<HTMLElement>(null);
  const { agents, plans, links, approvals } = state;
  const hidden = new Set(layout.folded.flatMap((id) => [...teamOf(id, plans, links)]));
  const visible = agents.filter((a) => !hidden.has(a.id) && (!tab || tab.ids.includes(a.id)));
  function size(id: string) {
    const a = agents.find((a) => a.id === id)!;
    const origin = layout.positions[id] ?? a;
    const close = visible.some((b) => {
      const pos = layout.positions[b.id] ?? b;
      return pos.x > origin.x && pos.x - origin.x < 440 && Math.abs(pos.y - origin.y) < 500;
    });
    return layout.sizes[id] ?? { width: close ? 350 : 420, height: 515 };
  }
  const nodes: Item[] = visible.map((agent): AgentNode => {
    const { id, x, y } = agent,
      open = layout.expanded.includes(id),
      tag = label(agent, approvals);
    return {
      id,
      type: 'agent',
      selected: id === selected,
      position: layout.positions[id] ?? { x, y },
      data: { agent, tag, open, team: tab ? 0 : teamOf(id, plans, links).size, folded: layout.folded.includes(id) },
      style: open ? size(id) : { width: 300 },
      ariaLabel: agent.name + ', ' + tag.text + ', ' + agent.task,
    };
  });
  if (!tab) nodes.push(...plannedNodes(plans).filter((n) => !hidden.has(n.id)));
  if (!tab) {
    const start = nodes.length ? Math.max(...nodes.map((n) => n.position.y + Number(n.style?.height ?? 120))) + 65 : 0;
    const saved = [
      ...props.library.cards,
      ...props.library.all
        .filter((s) => props.library.preference(s) === undefined)
        .slice(0, Math.max(0, 6 - props.library.cards.length)),
    ];
    saved.forEach((session, i) => {
      const id = 'external:' + keyOf(session);
      nodes.push({
        id,
        type: 'external',
        position: layout.positions[id] ?? { x: (i % 3) * 365, y: start + Math.floor(i / 3) * 145 },
        style: { width: 310 },
        data: { session },
        ariaLabel: session.title,
      });
    });
  }
  // Room for the overview at the top, the approvals bar at the bottom and the zoom buttons on the left.
  const rows = overview ? new Set(visible.map((a) => label(a, approvals).tone)).size : 0;
  const fit = { maxZoom: 1, padding: { top: `${76 + rows * 30}px`, bottom: '100px', left: '70px', right: '40px' } } as const;
  const fitted = useRef(!!layout.camera);
  useEffect(() => {
    if (fitted.current || props.library.loading || !nodes.length) return;
    const timer = window.setTimeout(() => {
      fitted.current = true;
      void flow.fitView(fit);
    }, 80);
    return () => clearTimeout(timer);
  }, [props.library.loading, nodes.length]);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = [...teamEdges(plans), ...edgesFrom(links, agents, MarkerType.ArrowClosed)].filter(
    (e) => ids.has(e.source) && ids.has(e.target),
  );
  const displayed = edges
    .map((edge) => {
      const from = delivery?.type === 'user' ? delivery.data.fromId : delivery?.agentId;
      const to = delivery?.type === 'user' ? delivery.agentId : delivery?.data.toId;
      const transfer =
        delivery &&
        edge.type === (delivery.type === 'user' ? 'message' : 'review') &&
        ((edge.source === from && edge.target === to) || (edge.source === to && edge.target === from));
      return transfer
        ? {
            ...edge,
            data: { event: delivery.id, reverse: edge.target === from, provider: agents.find((a) => a.id === from)?.provider },
          }
        : edge;
    })
    .filter((edge) => edges.length < 70 || edge.data || edge.source === selected || edge.target === selected || edge.type === 'team');
  function reveal(id: string) {
    const bounds = desk.current?.getBoundingClientRect();
    const n = flow.getNode(id);
    if (!bounds || !n) return;
    const {
      position: { x, y },
    } = n;
    const { width, height } = size(id);
    const camera = flow.getViewport();
    const zoom = Math.min(Math.max(camera.zoom, 0.82), 1.6, (bounds.height - 155) / height, (bounds.width - 44) / width);
    const left = Math.min(Math.max(camera.x + x * zoom, 20), bounds.width - width * zoom - 20);
    const top = Math.min(Math.max(camera.y + y * zoom, 22), bounds.height - height * zoom - 128);
    flow.setViewport({ x: left - x * zoom, y: top - y * zoom, zoom });
  }
  const toggle = (id: string, field: 'expanded' | 'folded') => {
    pick(id);
    if (field === 'expanded' && !layout.expanded.includes(id)) reveal(id);
    set((l) => ({ ...l, [field]: l[field].includes(id) ? l[field].filter((i) => i !== id) : [...l[field], id] }));
  };
  const resize = (id: string, width: number, height: number) => set((l) => ({ ...l, sizes: { ...l.sizes, [id]: { width, height } } }));
  function tidy() {
    const positions = { ...layout.positions };
    let x = 0,
      y = 0,
      h = 0;
    const columns = Math.ceil(Math.sqrt(visible.length * (layout.expanded.length ? 1.8 : 1)));
    visible.forEach((a, i) => {
      if (i % columns === 0) {
        x = 0;
        y += h + 52;
        h = 0;
      }
      positions[a.id] = { x, y };
      const open = layout.expanded.includes(a.id);
      x += (open ? (layout.sizes[a.id]?.width ?? 420) : 300) + 65;
      h = Math.max(h, open ? (layout.sizes[a.id]?.height ?? 515) : 124);
    });
    set({ ...layout, positions });
    requestAnimationFrame(() => flow.fitView(fit));
  }
  const keyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('button,input,textarea,select,summary')) return;
    const here = nodes.find((n) => n.id === (e.target as HTMLElement).closest<HTMLElement>('.react-flow__node')?.dataset.id);
    if (!here) return;
    if (e.key === 'Enter')
      return here.type === 'external'
        ? props.browse(keyOf(here.data.session))
        : here.type === 'planned'
          ? plan(here.data.plan.id)
          : focus(here.id);
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const next = nearest(nodes, here, e.key);
    if (next) desk.current?.querySelector<HTMLElement>('[data-id="' + CSS.escape(next) + '"]')?.focus();
  };
  return (
    <Desk.Provider value={{ ...props, toggle, resize }}>
      <main className="desk" ref={desk} onKeyDown={keyDown}>
        <ReactFlow<Item>
          nodes={nodes}
          edges={displayed}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          minZoom={0.12}
          maxZoom={1.6}
          nodesConnectable={false}
          deleteKeyCode={null}
          disableKeyboardA11y
          defaultViewport={layout.camera}
          fitView={!layout.camera}
          fitViewOptions={fit}
          onMoveEnd={(event, camera) => {
            if (event) fitted.current = true;
            set((l) => ({ ...l, camera }));
          }}
          onNodeClick={(e, n) => {
            pick(n.id);
            if (n.type === 'external') props.browse(keyOf(n.data.session));
            else if (n.type === 'planned') plan(n.data.plan.id);
            else if (flow.getZoom() < 0.52) reveal(n.id);
            else if (!(e.target as HTMLElement).closest('.nodrag')) toggle(n.id, 'expanded');
          }}
          onPaneClick={() => pick('')}
          onNodeDragStart={(_, n) => pick(n.id)}
          onNodesChange={(changes) => {
            for (const c of changes) {
              if (c.type === 'position' && c.position) {
                const pos = c.position;
                set((l) => ({ ...l, positions: { ...l.positions, [c.id]: pos } }));
              }
              if (c.type === 'dimensions' && c.resizing && c.dimensions) resize(c.id, c.dimensions.width, c.dimensions.height);
            }
          }}
          onNodeDragStop={(_, n) => {
            if (!tab && n.type === 'agent') post('agents/' + n.id + '/position', n.position).catch((e) => warn(e.message));
          }}
        >
          {prefs.dots && <Background gap={18} size={1} color="#45445d" />}
          <Controls showInteractive={false} fitViewOptions={fit} />
          {prefs.map && !!nodes.length && (
            <MiniMap pannable zoomable position="bottom-left" nodeColor="#8d7abf" maskColor="#10121dcc" nodeBorderRadius={5} />
          )}
        </ReactFlow>
        {!!visible.length && (
          <>
            <div className="overview surface">
              <button className="quiet" aria-expanded={overview} onClick={() => show(!overview)}>
                <strong>Agents Overview</strong>
                <small>{visible.length} total</small>
                {overview ? <ChevronUp /> : <ChevronDown />}
              </button>
              {overview && (
                <>
                  {(
                    [
                      ['Working', Activity, 'working'],
                      ['Idle', Pause, 'idle'],
                      ['Done', CheckCheck, 'done'],
                      ['Issues', AlertTriangle, 'bad'],
                      ['Needs you', Inbox, 'needs'],
                    ] as const
                  ).map(([title, Icon, tone]) => {
                    const group = visible.filter((a) => label(a, approvals).tone === tone);
                    return (
                      group.length > 0 && (
                        <button
                          className="quiet"
                          key={tone}
                          onClick={() => {
                            const a = group[(group.findIndex((a) => a.id === selected) + 1) % group.length];
                            pick(a.id);
                            flow.fitView({ nodes: [{ id: a.id }], maxZoom: 1 });
                          }}
                        >
                          <Icon />
                          {title}
                          <span className="grow" />
                          {group.length}
                        </button>
                      )
                    );
                  })}
                </>
              )}
            </div>
            <button className="tidy" title="Arrange visible agents in a grid" onClick={tidy}>
              <Grip />
              Tidy
            </button>
          </>
        )}
        {!nodes.length && (
          <div className="empty">
            <div className="start-icon">
              <Network size={34} />
            </div>
            <h2>{tab ? 'No agents in this view' : 'Start a session'}</h2>
            <p className="muted">
              {tab
                ? 'Use Edit view to include existing agents.'
                : 'Each agent works in its own Git worktree. Start with a task or let a manager propose a plan.'}
            </p>
            {!tab && (
              <div className="row">
                <button className="primary" onClick={() => add(true)}>
                  Plan with a manager
                </button>
                <button onClick={() => add(false)}>Add one agent</button>
              </div>
            )}
          </div>
        )}
        <div className="dock surface">
          <button className="quiet" onClick={inbox}>
            <Inbox />
            Approvals <small>{needs} pending</small>
          </button>
          <button className="quiet" onClick={git}>
            <GitBranch />
            Integration queue <small>{state.changes.filter((c) => !['landed', 'canceled'].includes(c.state)).length}</small>
          </button>
        </div>
      </main>
    </Desk.Provider>
  );
}
