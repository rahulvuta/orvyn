import dagre from '@dagrejs/dagre';
import {
  Background,
  Controls,
  MiniMap,
  NodeResizeControl,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type Viewport,
} from '@xyflow/react';
import { useState, useRef, useEffect, useMemo, memo, createContext, useContext, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronDown, CircleCheck, CircleX, Gauge, Inbox, Maximize2, Plus, LayoutGrid, Pencil, Waypoints, ChevronUp, Eye, EyeOff, GitCompare, Search, LayoutDashboard, TextCursorInput, Unlink } from 'lucide-react';
import type { Agent, State, LogEvent } from '../shared/types.ts';
import type { SavedSession, Subagent } from '../shared/sessions.ts';
import { label, type Label } from './App.tsx';
import { Inspector, NAMES, overlapNotes } from './panels.tsx';
import { ago, Mark, moves, Emblem, useSaved, type Preferences } from './ui.tsx';
import { merge } from './cards.ts';
import { breakLine } from './notes.ts';
import { Anchors, arrow, edgeTypes, edgesFrom, LINES, overlapEdges, reviewed, type Line } from './links.tsx';
import { plannedNodes, PlannedCard, teamEdges, teamOf, type PlannedNode } from './plans.tsx';
import { keyOf, SavedChat, type LibraryState } from './sessions.tsx';
import { doneOf, TaskRows } from './session-tasks.tsx';
import { post } from './api.ts';
import { freePlace, nearest } from './move.ts';
import { strip } from './strip.ts';
import { short } from './usage.tsx';
import { Menu, type Item as Entry } from './menu.tsx';

type Tab = { id: string; name: string; ids: string[] };
type Props = {
  library: LibraryState;
  state: State;
  live: LogEvent[];
  typing: Record<string, string>;
  prefs: Preferences;
  focus(id: string): void;
  plan(id: number): void;
  search(): void;
  add(manager: boolean): void;
  git(id?: number): void;
  go(page: 'inbox' | 'usage'): void;
  /** How many things wait for the user, as on the Approvals page. */
  needs: number;
  warn(s: string): void;
};
type Place = { x: number; y: number };
type Layout = {
  positions: Record<string, Place>;
  /** Set once the cards were arranged for the first time. Layouts saved for the older, larger cards do not have it. */
  tidied?: boolean;
  sizes: Record<string, { width: number; height: number }>;
  expanded: string[];
  folded: string[];
  /** How far each open card moved its neighbors, so closing it can put them back. */
  pushed?: Record<string, Record<string, Place>>;
  /** Kinds of line that are switched off. */
  off?: Line[];
  camera?: Viewport;
};
const CLOSED = { width: 300, height: 122 },
  /** With the tasks of a session on it. Still ends above the cards that were placed below a smaller one. */
  LISTING = { width: 300, height: 176 },
  OPEN = { width: 430, height: 540 },
  GAP = 46;

type CardData = {
  agent?: Agent;
  session?: SavedSession;
  /** Set if the card is an agent that `session` started, not `session` itself. */
  sub?: Subagent;
  tag: Label;
  open: boolean;
  /** Its name is being typed. */
  renaming?: boolean;
  team: number;
  folded: boolean;
  /** The exact action it waits for your answer on. */
  ask?: string;
  /** What its unlanded work breaks together with another's. */
  broken?: string;
  /** Where its unlanded edits meet those of another agent, short and in full. */
  overlap?: string;
  overlaps?: string;
};
type SessionNode = Node<CardData, 'session'>;
type Item = SessionNode | PlannedNode;

const Desk = createContext<Props>(null!);
type Hands = {
  toggle(id: string): void;
  fold(id: string): void;
  resize(id: string, width: number, height: number): void;
  open(id: string): void;
  continued(from: string, id: string): void;
  /** Takes the typed name, or none to keep the old one. */
  rename(id: string, name?: string): void;
};
const Hands = createContext<Hands>(null!);

function AgentChat({ agent: a, tag }: { agent: Agent; tag: Label }) {
  const { state, live, typing } = useContext(Desk);
  return (
    <Inspector
      embedded
      agent={a}
      label={tag}
      approvals={state.approvals.filter((p) => p.agentId === a.id)}
      changes={[]}
      live={live}
      typing={typing[a.id] ?? ''}
      overlaps={overlapNotes(a.id, state)}
    />
  );
}
const cardOf = (s: SavedSession, sub?: Subagent) => 'external:' + keyOf(s) + (sub ? '/' + sub.id : '');

/** From each conversation to the agents it started, as Claude Code keeps them. */
const subagentEdges = (sessions: SavedSession[]): Edge[] =>
  sessions.flatMap((s) =>
    (s.subagents ?? []).map((sub) => ({
      id: 'team:' + cardOf(s, sub),
      source: cardOf(s),
      target: cardOf(s, sub),
      type: 'team',
      focusable: false,
      selectable: false,
      markerEnd: arrow('team'),
      data: { label: `Subagent: ${sub.title}`, live: sub.active },
    })),
  );

function OutsideChat({ id, session, sub }: { id: string; session: SavedSession; sub?: Subagent }) {
  const { library } = useContext(Desk);
  const { continued } = useContext(Hands);
  return <SavedChat s={sub ? { ...session, updated: sub.updated, active: sub.active } : session} l={library} only={sub?.id} onContinue={(agent) => continued(id, agent)} />;
}

/** One card for every session, whether Orvyn started it or not. Closed it says what is going on; open it is the chat. */
const Card = memo(function Card({ id, selected, data }: NodeProps<SessionNode>) {
  const { agent: a, session: s, sub, tag, open, team, folded, ask, broken, overlap, overlaps } = data;
  const { toggle, fold, resize, open: full, rename } = useContext(Hands);
  const tasks = sub ? undefined : s?.tasks;
  const provider = (a ?? s)!.provider,
    name = a?.name ?? (sub ? 'Subagent' : NAMES[provider]);
  return (
    <>
      <div className="session column" data-provider={provider} data-tone={tag.tone} data-open={open} data-tasks={!!tasks}>
        <header className="session-title">
          <Mark provider={provider} />
          {data.renaming ? (
            <input
              className="rename nodrag"
              aria-label={`New name for ${name}`}
              autoFocus
              maxLength={40}
              defaultValue={name}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => rename(id, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== 'Escape') return;
                e.preventDefault();
                rename(id, e.key === 'Enter' ? e.currentTarget.value : undefined);
              }}
            />
          ) : (
            <strong>{name}</strong>
          )}
          {!sub && !data.renaming && <small>{a?.role ?? s!.origin}</small>}
          <span className="grow" />
          <span className="status" data-tone={tag.tone}>
            {tag.text}
          </span>
          {open && (
            <button className="quiet nodrag" aria-label={`Open ${name} as a page`} title="Open as a page" onClick={() => full(id)}>
              <Maximize2 />
            </button>
          )}
          <button
            className="quiet nodrag chevron"
            aria-label={`${open ? 'Close' : 'Open'} the chat with ${name}`}
            aria-expanded={open}
            onClick={() => toggle(id)}
          >
            <ChevronDown />
          </button>
        </header>
        <p className="session-task">{a?.title ?? sub?.title ?? s!.title}</p>
        {!open && tasks && (
          <>
            <TaskRows tasks={tasks} max={3} brief />
            <p className="session-line">{doneOf(tasks)}</p>
          </>
        )}
        {!open && !tasks && (
          <p className={'session-line' + (ask ? ' code' : broken ? ' broken' : overlap ? ' overlap' : '')} data-working={tag.tone === 'working' && !broken && !overlap} title={overlaps}>
            {!ask && broken && <Unlink />}
            {ask ?? broken ?? overlap ?? a?.activity ?? (sub ? `For ${s!.title}` : s!.cwd)}
          </p>
        )}
        {open && (
          <div className="session-chat column grow nodrag nowheel nopan">
            {a ? <AgentChat agent={a} tag={tag} /> : <OutsideChat id={id} session={s!} sub={sub} />}
          </div>
        )}
      </div>
      {team > 0 && (
        <button
          className="team nodrag"
          aria-expanded={!folded}
          aria-label={`${folded ? 'Show' : 'Hide'} the ${team} agents of ${name}`}
          title={folded ? 'Show its agents' : 'Hide its agents'}
          onClick={() => fold(id)}
        >
          {folded ? `+${team}` : '−'}
        </button>
      )}
      {open && selected && (
        <NodeResizeControl minWidth={340} minHeight={360} position="bottom-right" onResizeEnd={(_, p) => resize(id, p.width, p.height)} />
      )}
      <Anchors />
    </>
  );
});
const nodeTypes = { session: Card, planned: PlannedCard };

const COUNTS = [
  ['needs', 'need you', 'needs you'],
  ['bad', 'stopped', 'stopped'],
  ['working', 'working', 'working'],
  ['idle', 'waiting', 'waiting'],
  ['done', 'done', 'done'],
] as const;

/** The whole project in one line. Each part opens the page that has the rest. */
function Summary({ state, needs, git, go }: Pick<Props, 'state' | 'needs' | 'git' | 'go'>) {
  const s = strip(state, needs);
  const parts = s
    ? ([
        [s.landed, 'landed', CircleCheck, 'done', () => git(s.landedChange)],
        [s.blocked, 'blocked', CircleX, 'bad', () => git(s.blockedChange)],
        [s.needs, s.needs === 1 ? 'needs you' : 'need you', Inbox, 'needs', () => go('inbox')],
        [s.tokens, 'tokens', Gauge, 'idle', () => go('usage')],
      ] as const).filter(([n]) => n > 0)
    : [];
  if (!parts.length) return null;
  return (
    <div className="summary" role="group" aria-label="Project summary">
      {parts.map(([n, what, Icon, tone, open]) => (
        <button className="quiet" key={tone} data-tone={tone} aria-label={`${short(n)} ${what}`} title={`${short(n)} ${what}`} onClick={open}>
          <Icon />
          {short(n)} <span>{what}</span>
        </button>
      ))}
    </div>
  );
}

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
    <div className="stage">
      <ReactFlowProvider key={tab?.id ?? 'all'}>
        <Board
          {...props}
          storage={key + ':' + (tab?.id ?? 'all')}
          tab={tab}
          newView={() => edit({ id: crypto.randomUUID(), name: '', ids: [] })}
        >
          <div className="views" role="group" aria-label="Views">
            {[{ id: '', name: 'All agents' }, ...tabs].map((t) => (
              <button className="quiet" key={t.id} aria-pressed={t.id === (tab?.id ?? '')} onClick={() => select(t.id)}>
                {t.name}
              </button>
            ))}
            {tab && (
              <button className="quiet" title="Edit view" aria-label="Edit view" onClick={() => edit(tab)}>
                <Pencil />
              </button>
            )}
            <button
              className="quiet"
              title="New view"
              aria-label="New view"
              onClick={() => edit({ id: crypto.randomUUID(), name: '', ids: [] })}
            >
              <Plus />
            </button>
          </div>
          <Summary {...props} />
        </Board>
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

function Board(props: Props & { storage: string; tab?: Tab; newView(): void; children: React.ReactNode }) {
  const { state, tab, prefs, focus, plan, add, git, warn, library } = props;
  const { agents, plans, links, approvals, changes, overlaps, previews, assumptions } = state;
  const [layout, set] = useSaved<Layout>(props.storage, { positions: {}, sizes: {}, expanded: [], folded: [] });
  const [selected, pick] = useState('');
  const [naming, setNaming] = useState('');
  const flow = useReactFlow<Item>();
  const [far, setFar] = useState((layout.camera?.zoom ?? 1) < 0.52);
  const desk = useRef<HTMLElement>(null);
  /** Where you right-clicked, and on which card. */
  const [menu, ask] = useState<{ x: number; y: number; id?: string; at: number }>();

  // Lights up the line that a message or a verdict just travelled along.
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

  const visible = agents.filter((a) => {
    const hidden = layout.folded.some((id) => teamOf(id, plans, links).has(a.id));
    return !hidden && (!tab || tab.ids.includes(a.id));
  });
  const sizeOf = (id: string) =>
    layout.expanded.includes(id)
      ? (layout.sizes[id] ?? { ...OPEN, width: Math.min(OPEN.width, (desk.current?.clientWidth ?? 1000) - 24) })
      : library.all.some((s) => s.tasks && cardOf(s) === id)
        ? LISTING
        : CLOSED;

  /** What should be on the canvas. Where it is belongs to React Flow, see below. */
  const wanted = useMemo(() => {
    const hidden = new Set(layout.folded.flatMap((id) => [...teamOf(id, plans, links)]));
    const common = (id: string) => ({ id, type: 'session' as const, selected: id === selected, style: sizeOf(id) });
    const items: Item[] = visible.map((agent): SessionNode => {
      const tag = label(agent, approvals),
        meets = overlaps.find((o) => o.agents.includes(agent.id));
      return {
        ...common(agent.id),
        position: layout.positions[agent.id] ?? { x: agent.x, y: agent.y },
        ariaLabel: `${agent.name}, ${tag.text}, ${agent.title}`,
        data: {
          agent,
          session: undefined,
          tag,
          open: layout.expanded.includes(agent.id),
          renaming: naming === agent.id,
          team: tab ? 0 : teamOf(agent.id, plans, links).size,
          folded: layout.folded.includes(agent.id),
          ask: approvals.find((p) => p.agentId === agent.id)?.action,
          broken: breakLine(agent.id, state),
          overlap: meets && `Overlaps with ${agents.find((x) => x.id !== agent.id && meets.agents.includes(x.id))?.name} on ${meets.name}`,
          overlaps: overlapNotes(agent.id, state).map((n) => n.text).join('\n') || undefined,
        },
      };
    });
    if (tab) return items;
    items.push(...plannedNodes(plans).filter((n) => !hidden.has(n.id)));
    const start = items.length ? Math.max(...items.map((n) => n.position.y)) + 200 : 0;
    const outside = library.all.filter((s) => library.preference(s) === undefined);
    const found = [...library.cards, ...outside.slice(0, Math.max(0, 6 - library.cards.length))];
    const taken = [...items.map((n) => n.id), ...found.flatMap((s) => [cardOf(s), ...(s.subagents ?? []).map((sub) => cardOf(s, sub))])].flatMap((id) => {
      const at = layout.positions[id] ?? items.find((n) => n.id === id)?.position;
      return at ? [{ ...at, ...sizeOf(id) }] : [];
    });
    found.forEach((session) => {
      const id = cardOf(session);
      const position = layout.positions[id] ?? freePlace(taken, start, sizeOf(id));
      if (!layout.positions[id]) taken.push({ ...position, ...sizeOf(id) });
      items.push({
        ...common(id),
        position,
        ariaLabel: session.title,
        data: {
          agent: undefined,
          session,
          tag: session.active ? { text: 'Working', tone: 'working' } : { text: ago(session.updated), tone: 'done' },
          open: layout.expanded.includes(id),
          team: session.subagents?.length ?? 0,
          folded: layout.folded.includes(id),
          ask: undefined,
        },
      });
    });
    // After all conversations have their place, so none ends up under a subagent.
    for (const session of found) {
      const parent = cardOf(session);
      if (layout.folded.includes(parent)) continue;
      const at = items.find((n) => n.id === parent)!.position;
      for (const sub of session.subagents ?? []) {
        const id = cardOf(session, sub);
        const position = layout.positions[id] ?? freePlace(taken, at.y + sizeOf(parent).height + 84, CLOSED, at.x);
        if (!layout.positions[id]) taken.push({ ...position, ...CLOSED });
        items.push({
          ...common(id),
          position,
          ariaLabel: `Subagent of ${session.title}: ${sub.title}`,
          data: {
            agent: undefined,
            session,
            sub,
            tag: sub.active ? { text: 'Working', tone: 'working' } : { text: ago(sub.updated), tone: 'done' },
            open: layout.expanded.includes(id),
            team: 0,
            folded: false,
            ask: undefined,
          },
        });
      }
    }
    return items;
  }, [state, library, layout.expanded, layout.sizes, layout.folded, selected, tab, naming]);

  // React Flow keeps its own copy, because it stores each card's measured size there. Handing it fresh objects on every
  // move threw that size away, and a card without a size is hidden: dragging one made all of them disappear.
  const [nodes, setNodes, changeNodes] = useNodesState<Item>(wanted);
  useEffect(() => {
    setNodes((old) => merge(old, wanted));
  }, [wanted]);

  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  /** Moves cards to where they belong now. Always takes all places, so a new move can take over from one in progress. */
  function glide(positions: Record<string, Place>) {
    cancelAnimationFrame(frame.current);
    const from = new Map(flow.getNodes().map((n) => [n.id, n.position]));
    const began = performance.now(),
      time = moves() ? 420 : 0;
    const step = () => {
      const t = time ? Math.min(1, (performance.now() - began) / time) : 1,
        k = 1 - (1 - t) ** 4;
      setNodes((all) =>
        all.map((n) => {
          const to = positions[n.id],
            at = from.get(n.id);
          if (!to || !at || n.dragging || (to.x === n.position.x && to.y === n.position.y)) return n;
          return { ...n, position: { x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k } };
        }),
      );
      if (t < 1) frame.current = requestAnimationFrame(step);
    };
    step();
  }
  const placeOf = (id: string, l: Layout) => l.positions[id] ?? flow.getNode(id)?.position ?? { x: 0, y: 0 };

  /** Where you were looking before the first card opened, until you move the view yourself. */
  const back = useRef<Viewport>(undefined);
  /** Opens a card into its chat where it is, and makes room by moving what is below or beside it. */
  function toggle(id: string) {
    pick(id);
    const positions: Record<string, Place> = Object.fromEntries(nodes.map((n) => [n.id, placeOf(n.id, layout)]));
    const pushed = { ...layout.pushed };
    const opening = !layout.expanded.includes(id);
    if (opening) {
      const size = layout.sizes[id] ?? { ...OPEN, width: Math.min(OPEN.width, desk.current!.clientWidth - 24) };
      const me = positions[id];
      const others = nodes.filter((n) => n.id !== id && n.type === 'session').map((n) => ({ id: n.id, ...positions[n.id], ...sizeOf(n.id) }));
      const below = others.filter((o) => o.y >= me.y + sizeOf(id).height - 12 && o.x < me.x + size.width + 12 && o.x + o.width > me.x);
      const beside = others.filter(
        (o) => !below.includes(o) && o.x >= me.x + CLOSED.width - 12 && o.y < me.y + size.height && o.y + o.height > me.y,
      );
      const down = below.length ? Math.max(0, me.y + size.height + GAP - Math.min(...below.map((o) => o.y))) : 0;
      const right = beside.length ? Math.max(0, me.x + size.width + GAP - Math.min(...beside.map((o) => o.x))) : 0;
      pushed[id] = Object.fromEntries([
        ...below.map((o) => [o.id, { x: 0, y: down }]),
        ...beside.map((o) => [o.id, { x: right, y: 0 }]),
      ]);
      back.current ??= flow.getViewport();
      reveal(me, size);
    } else if (back.current && layout.expanded.length === 1) {
      void flow.setViewport(back.current, { duration: moves() ? 420 : 0 });
      back.current = undefined;
    }
    const sign = opening ? 1 : -1;
    for (const [other, by] of Object.entries(pushed[id] ?? {}))
      if (positions[other]) positions[other] = { x: positions[other].x + by.x * sign, y: positions[other].y + by.y * sign };
    if (!opening) delete pushed[id];
    set((l) => ({
      ...l,
      pushed,
      positions: { ...l.positions, ...positions },
      expanded: opening ? [...l.expanded, id] : l.expanded.filter((x) => x !== id),
    }));
    glide(positions);
  }
  function reveal({ x, y }: Place, { width, height }: { width: number; height: number }) {
    const bounds = desk.current!.getBoundingClientRect();
    const camera = flow.getViewport();
    const zoom = Math.min(Math.max(camera.zoom, 0.85), (bounds.height - 150) / height, (bounds.width - 24) / width);
    const left = Math.min(Math.max(camera.x + x * camera.zoom, 12), bounds.width - width * zoom - 12);
    const top = Math.min(Math.max(camera.y + y * camera.zoom, 74), bounds.height - height * zoom - 74);
    void flow.setViewport({ x: left - x * zoom, y: top - y * zoom, zoom }, { duration: moves() ? 420 : 0 });
  }
  const fit = { maxZoom: 1, padding: { top: '84px', bottom: '84px', left: '32px', right: '32px' } } as const;
  const fitAll = () => void flow.fitView({ ...fit, duration: moves() ? 420 : 0 });
  /** Every team becomes a tree, with a reviewer under whose work it reviews. The trees then fill rows, biggest first. */
  function tidy() {
    // The cards as they are now: one may have taken another's place since the last render.
    const cards = flow.getNodes().filter((n) => n.type === 'session' || edges.some((e) => e.target === n.id));
    const teams = new Map(cards.map((n) => [n.id, [n.id]]));
    for (const { source, target } of edges) {
      const [a, b] = [teams.get(source), teams.get(target)];
      if (!a || !b || a === b) continue;
      a.push(...b);
      for (const id of b) teams.set(id, a);
    }
    const blocks = [...new Set(teams.values())].map((ids) => {
      const g = new dagre.graphlib.Graph().setGraph({ rankdir: 'TB', nodesep: 56, ranksep: 84 }).setDefaultEdgeLabel(() => ({}));
      for (const id of ids) g.setNode(id, { ...sizeOf(id) });
      const join = (from: string, to: string) => {
        if (g.hasNode(from) && g.hasNode(to) && !g.hasEdge(to, from)) g.setEdge(from, to);
      };
      for (const e of [...teamEdges(plans), ...subagentEdges(library.all)]) join(e.source, e.target);
      for (const l of links) if (l.kind === 'review') join(l.to, l.from);
      // A chat only decides where a card goes when nothing else does, so teammates who talk stay side by side.
      for (const l of links) if (l.kind === 'message' && !(g.nodeEdges(l.from)?.length && g.nodeEdges(l.to)?.length)) join(l.to, l.from);
      dagre.layout(g);
      return { g, width: g.graph().width!, height: g.graph().height! };
    });
    blocks.sort((a, b) => b.height - a.height || b.width - a.width);
    const area = blocks.reduce((sum, b) => sum + (b.width + 56) * (b.height + 84), 0);
    const wide = Math.max(CLOSED.width * 4 + 170, Math.sqrt(area * 1.7), ...blocks.map((b) => b.width));
    const positions: Record<string, Place> = {};
    let x = 0,
      y = 0,
      tallest = 0;
    for (const { g, width, height } of blocks) {
      if (x && x + width > wide) [x, y, tallest] = [0, y + tallest + 84, 0];
      for (const id of g.nodes()) {
        const n = g.node(id);
        positions[id] = { x: x + n.x - n.width / 2, y: y + n.y - n.height / 2 };
      }
      x += width + 56;
      tallest = Math.max(tallest, height);
    }
    set((l) => ({ ...l, tidied: true, pushed: {}, positions: { ...l.positions, ...positions } }));
    glide(positions);
    setTimeout(fitAll, moves() ? 440 : 0);
  }

  const fitted = useRef(!!layout.camera && !!layout.tidied);
  useEffect(() => {
    if (fitted.current || library.loading || !nodes.length) return;
    const timer = window.setTimeout(() => {
      fitted.current = true;
      if (layout.tidied) void flow.fitView(fit);
      else tidy();
    }, 80);
    return () => clearTimeout(timer);
  }, [library.loading, nodes.length]);

  const now = useRef<Hands>(null!);
  now.current = {
    toggle,
    fold: (id) =>
      set((l) => ({ ...l, folded: l.folded.includes(id) ? l.folded.filter((x) => x !== id) : [...l.folded, id] })),
    resize: (id, width, height) => set((l) => ({ ...l, sizes: { ...l.sizes, [id]: { width, height } } })),
    open: (id) => focus(id.replace(/^external:/, '').split('/')[0]),
    rename: (id, name) => {
      // Enter closes the field, which then also loses focus: only the first of the two counts.
      if (naming !== id) return;
      setNaming('');
      const next = name?.trim();
      if (next && next !== agents.find((a) => a.id === id)?.name) post(`agents/${id}/name`, { name: next }).catch((e: Error) => warn(e.message));
      // Back to the card, unless you left the field by clicking elsewhere.
      if (document.activeElement?.matches('input.rename')) desk.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
    },
    /** The agent takes over the place and the open chat of the session it continues. */
    continued: (from, id) => {
      const place = placeOf(from, layout);
      set((l) => ({ ...l, positions: { ...l.positions, [id]: place }, expanded: [...l.expanded.filter((x) => x !== from), id] }));
      pick(id);
      post(`agents/${id}/position`, place).catch((e: Error) => warn(e.message));
    },
  };
  const hands = useMemo<Hands>(
    () => ({
      toggle: (id) => now.current.toggle(id),
      fold: (id) => now.current.fold(id),
      resize: (...a) => now.current.resize(...a),
      open: (id) => now.current.open(id),
      continued: (...a) => now.current.continued(...a),
      rename: (...a) => now.current.rename(...a),
    }),
    [],
  );

  const all = useMemo(() => {
    const working = new Set(agents.filter((a) => a.status === 'running').map((a) => a.id));
    const own = [...teamEdges(plans), ...edgesFrom(links, agents, changes), ...overlapEdges(overlaps, previews, assumptions, agents)].map((e): Edge => ({
      ...e,
      data: { ...e.data, live: e.type !== 'overlap' && e.type !== 'broken' && (working.has(e.source) || working.has(e.target)) },
    }));
    return [...own, ...subagentEdges(library.all)];
  }, [agents, plans, links, changes, overlaps, previews, assumptions, library.all]);
  const shown = new Set(nodes.map((n) => n.id));
  const possible = all.filter((e) => shown.has(e.source) && shown.has(e.target));
  const off = layout.off ?? [];
  const from = delivery?.type === 'user' ? delivery.data.fromId : delivery?.agentId;
  const to = delivery?.type === 'user' ? delivery.agentId : delivery?.data.toId;
  const edges = possible
    .filter((e) => !off.includes(e.type as Line))
    .map((e) => {
      const carries =
        delivery &&
        e.type === (delivery.type === 'user' ? 'message' : 'review') &&
        ((e.source === from && e.target === to) || (e.source === to && e.target === from));
      return carries ? { ...e, data: { ...e.data, event: delivery.id, reverse: e.target === from } } : e;
    })
    .filter((e) => possible.length < 70 || e.source === selected || e.target === selected || e.type === 'team' || e.type === 'overlap' || e.type === 'broken');

  /** What the menu offers: for a card what that card can do, elsewhere what the canvas can. */
  function offers(id?: string): { label: string; items: Entry[] } {
    const node = nodes.find((n) => n.id === id);
    if (node?.type === 'planned')
      return { label: 'Planned task', items: [[<Waypoints />, 'Open plan', () => plan(node.data.plan.id)]] };
    if (node) {
      const { agent: a, open, team, folded } = node.data;
      const change = a && changes.findLast((c) => c.agentId === a.id && c.state !== 'canceled');
      const items: Entry[] = [
        [open ? <ChevronUp /> : <ChevronDown />, open ? 'Close chat' : 'Open chat', () => toggle(node.id)],
        [<Maximize2 />, 'Open as a page', () => hands.open(node.id)],
      ];
      if (a) items.push([<TextCursorInput />, 'Rename', () => setNaming(a.id)]);
      if (change) items.push([<GitCompare />, 'View changes', () => git(change.id)]);
      if (team) items.push([folded ? <Eye /> : <EyeOff />, folded ? 'Show its agents' : 'Hide its agents', () => hands.fold(node.id)]);
      return { label: a?.name ?? 'Session', items };
    }
    return {
      label: 'Canvas',
      items: [
        [<Plus />, 'New agent', () => add(false)],
        [<Waypoints />, 'Plan with a manager', () => add(true)],
        [<LayoutDashboard />, 'New view', props.newView],
        null,
        [<Search />, 'Search or jump to', props.search, '⌘K'],
        [<Maximize2 />, 'Show everything', fitAll],
        [<LayoutGrid />, 'Tidy up', tidy],
      ],
    };
  }
  /** The browser keeps its own menu where it helps: in a chat, in a field and on selected text. */
  const contextMenu = (e: MouseEvent) => {
    const target = e.target as Element;
    if (!target.closest('.react-flow__pane, .empty') || target.closest('.session-chat, input, textarea, a')) return;
    if (!getSelection()?.isCollapsed) return;
    e.preventDefault();
    const id = target.closest<HTMLElement>('.react-flow__node')?.dataset.id;
    pick(id ?? '');
    // The menu key on a keyboard gives no pointer position, so it opens at the focused element.
    const r = target.getBoundingClientRect();
    const keyboard = !e.clientX && !e.clientY;
    ask({ x: keyboard ? r.x + 24 : e.clientX, y: keyboard ? r.y + 24 : e.clientY, id, at: e.timeStamp });
  };

  const keyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('button,input,textarea,select,summary,[tabindex="0"]:not(.react-flow__node)')) return;
    const here = nodes.find((n) => n.id === (e.target as HTMLElement).closest<HTMLElement>('.react-flow__node')?.dataset.id);
    if (!here) return;
    if (e.key === 'Enter') return here.type === 'planned' ? plan(here.data.plan.id) : toggle(here.id);
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const next = nearest(nodes, here, e.key);
    if (next) desk.current?.querySelector<HTMLElement>('[data-id="' + CSS.escape(next) + '"]')?.focus();
  };
  return (
    <Desk.Provider value={props}>
      <Hands.Provider value={hands}>
        <main
          className="desk"
          ref={desk}
          data-far={far}
          onKeyDown={keyDown}
          onContextMenu={contextMenu}
          onPointerMove={(e) => {
            const r = desk.current!.getBoundingClientRect();
            desk.current!.style.setProperty('--mx', e.clientX - r.x + 'px');
            desk.current!.style.setProperty('--my', e.clientY - r.y + 'px');
          }}
        >
          <ReactFlow<Item>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={changeNodes}
            minZoom={0.12}
            maxZoom={1.6}
            nodesConnectable={false}
            deleteKeyCode={null}
            disableKeyboardA11y
            defaultViewport={layout.camera}
            fitView={!layout.camera}
            fitViewOptions={fit}
            onMove={(_, camera) => setFar(camera.zoom < 0.52)}
            onMoveEnd={(event, camera) => {
              if (event) {
                fitted.current = true;
                back.current = undefined;
              }
              set((l) => ({ ...l, camera }));
            }}
            onNodeClick={(e, n) => {
              if (n.type === 'planned') plan(n.data.plan.id);
              else if (!(e.target as HTMLElement).closest('.nodrag')) toggle(n.id);
            }}
            onEdgeClick={(_, e) => {
              if (e.data?.plan !== undefined) return plan(e.data.plan as number);
              const change = e.type === 'review' ? reviewed(e.source, e.target, links, changes) : undefined;
              if (change) git(change.id);
              else if (!layout.expanded.includes(e.target)) toggle(e.target);
            }}
            onPaneClick={() => pick('')}
            onMoveStart={(event) => event && ask(undefined)}
            onNodeDragStart={(_, n) => pick(n.id)}
            onNodeDragStop={(_, n) => {
              set((l) => ({
                ...l,
                positions: { ...l.positions, [n.id]: n.position },
                // You chose this place, so closing a neighbor no longer moves it.
                pushed: Object.fromEntries(
                  Object.entries(l.pushed ?? {}).map(([by, moved]) => [by, Object.fromEntries(Object.entries(moved).filter(([id]) => id !== n.id))]),
                ),
              }));
              if (!tab && n.type === 'session' && n.data.agent)
                post('agents/' + n.id + '/position', n.position).catch((e: Error) => warn(e.message));
            }}
          >
            {prefs.dots && <Background id="grid" gap={22} size={1.4} />}
            {prefs.dots && <Background id="lit" className="lit" gap={22} size={2} />}
            <Controls showInteractive={false} showFitView={false} position="bottom-left">
              <button className="react-flow__controls-button" title="Show everything" aria-label="Show everything" onClick={fitAll}>
                <Maximize2 />
              </button>
              <button className="react-flow__controls-button" title="Tidy up" aria-label="Tidy up" onClick={tidy}>
                <LayoutGrid />
              </button>
            </Controls>
            {prefs.map && nodes.length > 3 && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                nodeBorderRadius={14}
                nodeClassName={(n) => (n.type === 'session' ? (n.data as CardData).tag.tone : '')}
              />
            )}
          </ReactFlow>
          <div className="over">
            {props.children}
            <div className="counts">
              {COUNTS.map(([tone, many, one]) => {
                const group = visible.filter((a) => label(a, approvals).tone === tone);
                return (
                  group.length > 0 && (
                    <button
                      className="quiet status"
                      data-tone={tone}
                      key={tone}
                      onClick={() => {
                        const a = group[(group.findIndex((a) => a.id === selected) + 1) % group.length];
                        pick(a.id);
                        void flow.fitView({ nodes: [{ id: a.id }], maxZoom: 1, duration: moves() ? 420 : 0 });
                      }}
                    >
                      {group.length} {group.length === 1 ? one : many}
                    </button>
                  )
                );
              })}
            </div>
          </div>
          {possible.length > 0 && (
            <div className="legend" role="group" aria-label="Lines">
              {(['message', 'review', 'team', ...(['overlap', 'broken'] as const).filter((k) => possible.some((e) => e.type === k))] as const)
                .map((k) => (
                  <button
                    className="quiet"
                    key={k}
                    data-kind={k}
                    aria-pressed={!off.includes(k)}
                    title={off.includes(k) ? 'Show these lines' : 'Hide these lines'}
                    onClick={() => set((l) => ({ ...l, off: off.includes(k) ? off.filter((x) => x !== k) : [...off, k] }))}
                  >
                    {LINES[k].name}
                  </button>
                ))}
            </div>
          )}
          {!nodes.length && (
            <div className="empty">
              <Emblem size={92} busy />
              <h2>{tab ? 'No agents in this view' : 'Put an agent to work'}</h2>
              <p className="muted">
                {tab
                  ? 'Edit the view to choose agents for it.'
                  : 'Each one gets its own copy of the code. A manager can split a bigger goal between several.'}
              </p>
              {!tab && (
                <div className="row">
                  <button className="primary" onClick={() => add(false)}>
                    <Plus />
                    New agent
                  </button>
                  <button onClick={() => add(true)}>
                    <Waypoints />
                    Plan with a manager
                  </button>
                </div>
              )}
            </div>
          )}
          {menu && <Menu key={menu.at} x={menu.x} y={menu.y} {...offers(menu.id)} close={() => ask((m) => (m === menu ? undefined : m))} />}
        </main>
      </Hands.Provider>
    </Desk.Provider>
  );
}
