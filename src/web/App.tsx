import { Background, Controls, MarkerType, ReactFlow, useNodesState, useReactFlow, ReactFlowProvider, type Node, type NodeProps } from '@xyflow/react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Agent, Approval } from '../shared/types.ts';
import { ActivityPanel } from './activity.tsx';
import { post, useOrvyn } from './api.ts';
import { GitHubPanel } from './github.tsx';
import { GraphView } from './graph.tsx';
import type { Marks } from './impact.tsx';
import { ChangePanel, LandCard, MergeLine } from './merge.tsx';
import { Anchors, edgeTypes, edgesFrom } from './links.tsx';
import { nearest } from './move.ts';
import type { News } from './news.ts';
import { needsYou, PlanCards, PlanList, plannedNodes, PlannedCard, PlanPanel, teamEdges, teamOf, type PlannedNode } from './plans.tsx';
import { Alerts, notify } from './notify.tsx';
import { ApprovalCard, Inspector, NewAgent, OpenProject } from './panels.tsx';
import { ReviewCard } from './review.tsx';
import { RolesPanel } from './roles.tsx';
import { UsagePanel } from './usage.tsx';

export type Label = { text: string; tone: 'working' | 'needs' | 'bad' | 'done' | 'idle' };

export function label(a: Agent, approvals: Approval[]): Label {
  switch (a.status) {
    case 'queued': return { text: 'Queued', tone: 'idle' };
    case 'running': return { text: 'Working', tone: 'working' };
    case 'waiting': return approvals.some((p) => p.agentId === a.id) ? { text: 'Needs you', tone: 'needs' } : { text: a.activity.startsWith('Interrupted') ? 'Paused' : 'Waiting', tone: 'idle' };
    case 'completed': return { text: 'Done', tone: 'done' };
    case 'blocked': return { text: 'Blocked', tone: 'bad' };
    case 'failed': return { text: 'Failed', tone: 'bad' };
    case 'disconnected': return { text: 'Disconnected', tone: 'bad' };
    case 'canceled': return { text: 'Stopped', tone: 'idle' };
  }
}

type Team = { size: number; hidden: boolean; toggle(): void };
type AgentNode = Node<{ agent: Agent; label: Label; team: Team }, 'agent'>;

function Card({ data: { agent, label, team } }: NodeProps<AgentNode>) {
  return (
    <div className="card" data-tone={label.tone}>
      <div className="card-top"><strong>{agent.name}</strong><span className="muted">{agent.role}, {agent.model}</span><span className="status" data-tone={label.tone}>{label.text}</span></div>
      <p className="card-task">{agent.task}</p>
      <p className="card-activity">{agent.activity}</p>
      {team.size > 0 && <button className="card-team nodrag" aria-expanded={!team.hidden} onClick={(e) => { e.stopPropagation(); team.toggle(); }}>{team.hidden ? 'Show' : 'Hide'} its team of {team.size}</button>}
      <Anchors />
    </div>
  );
}
const nodeTypes = { agent: Card, planned: PlannedCard };

type Panel = { show: 'agent'; id: string } | { show: 'change'; id: number } | { show: 'plan'; id: number | null } | { show: 'new'; role?: string } | { show: 'inbox' | 'project' | 'roles' | 'plans' | 'activity' | 'github' | 'usage' } | null;

function Workspace() {
  const { state, live, typing, problem, reload } = useOrvyn((n) => notify(n, () => openItem.current(n)));
  const [panel, setPanel] = useState<Panel>(null);
  const [view, setView] = useState<'agents' | 'graph'>('agents');
  const [nodes, setNodes, onNodesChange] = useNodesState<AgentNode | PlannedNode>([]);
  const [notice, setNotice] = useState('');
  const [marks, setMarks] = useState<Marks | null>(null);
  const [folded, setFolded] = useState<string[]>([]);
  const flow = useReactFlow();
  const desk = useRef<HTMLElement>(null);
  const agents = state?.agents ?? [];
  // A notification can be clicked long after it was shown, so this looks at what is there now.
  const openItem = useRef((_: News) => {});
  openItem.current = ({ agentId, change }) => {
    if (state?.changes.some((c) => c.id === change)) setPanel({ show: 'change', id: change! });
    else if (agents.some((a) => a.id === agentId)) setPanel({ show: 'agent', id: agentId });
    else setNotice('That item is not in the open repository.');
  };
  const approvals = state?.approvals ?? [];
  const selected = panel?.show === 'agent' ? panel.id : null;

  const plans = state?.plans ?? [];
  const away = new Set(folded.flatMap((id) => [...teamOf(id, plans, state?.links ?? [])]));
  const ahead = plannedNodes(plans);

  useEffect(() => {
    setNodes((old) => [...agents.map((agent): AgentNode => {
      const before = old.find((n): n is AgentNode => n.id === agent.id);
      const team = { size: teamOf(agent.id, plans, state?.links ?? []).size, hidden: folded.includes(agent.id), toggle: () => setFolded((f) => (f.includes(agent.id) ? f.filter((x) => x !== agent.id) : [...f, agent.id])) };
      const tag = label(agent, approvals);
      return { ...before, id: agent.id, type: 'agent', position: before?.position ?? { x: agent.x, y: agent.y }, selected: agent.id === selected, hidden: away.has(agent.id), data: { agent, label: tag, team }, ariaLabel: `${agent.name}, ${agent.role}, ${tag.text}: ${agent.task}` };
    }), ...ahead.map((n) => ({ ...n, hidden: away.has(n.id) }))]);
  }, [state, selected, folded]);

  // Bring every card into view when one is added, planned ones move or the panel changes the space, never while someone is only watching.
  const count = agents.length + ahead.length - away.size;
  const spots = ahead.map((n) => `${n.position.x},${n.position.y}`).join(' ');
  useEffect(() => { if (count) setTimeout(() => flow.fitView({ maxZoom: 1, padding: '24px', duration: 200 }), 200); }, [count, spots, state?.project?.path, panel === null, view]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typingIn = (e.target as HTMLElement).closest('input, textarea, select');
      if (e.key === 'Escape') { setPanel(null); if (selected) focusNode(selected); }
      if (e.key.toLowerCase() === 'a' && !typingIn && !e.metaKey && !e.ctrlKey && !e.altKey) setPanel({ show: 'inbox' });
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [selected]);

  const focusNode = (id: string) => desk.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.focus();

  const open = (n: AgentNode | PlannedNode) => setPanel(n.type === 'planned' ? { show: 'plan', id: n.data.plan.id } : { show: 'agent', id: n.id });

  /** Arrows go to the nearest card in that direction. */
  const onDeskKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('button') && !e.key.startsWith('Arrow')) return;
    const id = (e.target as HTMLElement).closest<HTMLElement>('.react-flow__node')?.dataset.id;
    const here = nodes.find((n) => n.id === id);
    if (!here) return;
    if (e.key === 'Enter') return open(here);
    if (e.key.startsWith('Arrow')) e.preventDefault();
    const next = nearest(nodes.filter((n) => !n.hidden), here, e.key);
    if (next) focusNode(next);
  };

  if (!state) return <main className="blank">{problem || 'Loading'}</main>;

  const working = agents.filter((a) => a.status === 'running').length;
  const agent = agents.find((a) => a.id === selected);
  const ready = state.changes.filter((c) => c.state === 'awaiting');
  const stuck = state.changes.filter((c) => c.state === 'submitted' && c.review === 'stuck');
  const asking = plans.filter(needsYou);
  // A reviewer that stopped is already named on the card of its review.
  const blocked = agents.filter((a) => a.status === 'blocked' && !stuck.some((c) => c.detail.startsWith(`${a.name} `)) && !asking.some((p) => p.tasks.some((t) => t.agentId === a.id && t.state === 'blocked')));
  const paused = agents.filter((a) => a.status === 'waiting' && a.activity.startsWith('Interrupted after')); // by Orvyn's step limit, not by the user
  const needs = approvals.length + ready.length + stuck.length + blocked.length + paused.length + asking.length;
  const change = panel?.show === 'change' ? state.changes.find((c) => c.id === panel.id) : undefined;
  const plan = panel?.show === 'plan' ? plans.find((p) => p.id === panel.id) : undefined;
  const show = !state.project ? { show: 'project' as const } : panel;

  return (
    <div className="app">
      <header className="bar">
        <h1>Orvyn</h1>
        {state.project && <button className="quiet" onClick={() => setPanel({ show: 'project' })} title={state.project.path}>{state.project.name}</button>}
        {state.project && <span className="muted">{working} working</span>}
        <button className={needs ? 'needs' : 'quiet'} onClick={() => setPanel({ show: 'inbox' })}>{needs} need{needs === 1 ? 's' : ''} you</button>
        <span className="grow" />
        {state.project && <button className="quiet" onClick={() => setPanel({ show: 'plans' })}>Plans</button>}
        {state.project && <button className="quiet" onClick={() => setPanel({ show: 'activity' })}>Activity</button>}
        {state.project && <button className="quiet" onClick={() => setPanel({ show: 'github' })}>GitHub</button>}
        {state.project && <button className="quiet" onClick={() => setPanel({ show: 'roles' })}>Roles</button>}
        {state.project && <button className="quiet" onClick={() => setPanel({ show: 'usage' })}>Usage</button>}
        {state.project && <button className="quiet" aria-pressed={view === 'graph'} onClick={() => { setView(view === 'graph' ? 'agents' : 'graph'); setPanel(null); }}>Graph</button>}
        {state.project && <button className="primary" onClick={() => setPanel({ show: 'new' })}>Add agent</button>}
      </header>
      {(problem || notice) && <p className="banner" role="alert">{problem || notice}{!problem && <button className="quiet" onClick={() => setNotice('')}>Dismiss</button>}</p>}
      <div className="split">
        {state.project && view === 'graph' ? <GraphView key={state.project.path} marks={marks} onClear={() => setMarks(null)} covered={!!show} onSelect={() => setPanel(null)} /> : <main className="desk" ref={desk} onKeyDown={onDeskKey}>
          <ReactFlow
            className="light" nodes={nodes} edges={[...teamEdges(plans), ...edgesFrom(state.links, agents, MarkerType.ArrowClosed)].filter((e) => !away.has(e.source) && !away.has(e.target))} edgeTypes={edgeTypes} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
            nodesConnectable={false} deleteKeyCode={null} disableKeyboardA11y minZoom={0.2} maxZoom={1.5}
            onNodeClick={(_, n) => open(n)}
            onNodeDragStop={(_, n) => { post(`agents/${n.id}/position`, n.position).catch((e) => setNotice(`The new position was not saved: ${e.message}`)); }}
            proOptions={{ hideAttribution: false }}
          >
            <Background gap={24} size={1.5} />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
          {state.project && !agents.length && !ahead.length && <div className="empty"><p>No agents yet. Each one works in its own copy of <strong>{state.project.name}</strong>, so your files stay as they are.</p><div className="row"><button className="primary" onClick={() => setPanel({ show: 'new', role: 'project-manager' })}>Plan with a manager</button><button onClick={() => setPanel({ show: 'new' })}>Add one agent</button></div></div>}
        </main>}
        {show && (
          <aside className="panel" aria-label="Details">
            {show.show === 'project' && <OpenProject project={state.project} onDone={() => { setPanel(null); reload(); }} />}
            {show.show === 'new' && <NewAgent key={show.role} role={show.role} onDone={(id) => setPanel({ show: 'agent', id })} />}
            {show.show === 'inbox' && <section className="scroll"><h2>Needs you</h2>
              <PlanCards plans={asking} agents={agents} onOpen={(id) => setPanel({ show: 'plan', id })} />
              {approvals.map((p) => <ApprovalCard key={p.id} approval={p} agent={agents.find((a) => a.id === p.agentId)} />)}
              {stuck.map((c) => <ReviewCard key={c.id} change={c} onOpen={() => setPanel({ show: 'change', id: c.id })} />)}
              {[...blocked, ...paused].map((a) => <article key={a.id} className="approval"><p><strong>{a.name}</strong> is {a.status === 'blocked' ? 'blocked' : 'paused'}</p><p>{a.activity}</p><div className="row"><button onClick={() => setPanel({ show: 'agent', id: a.id })}>Open {a.name}</button></div></article>)}
              {ready.map((c) => <LandCard key={c.id} change={c} onOpen={() => setPanel({ show: 'change', id: c.id })} />)}
              {!needs && <p className="muted">Nothing is waiting for you.</p>}
              <Alerts />
            </section>}
            {show.show === 'roles' && <RolesPanel />}
            {show.show === 'github' && <GitHubPanel />}
            {show.show === 'activity' && <ActivityPanel agents={agents} latest={live.at(-1)?.id ?? 0} onAgent={(id) => setPanel({ show: 'agent', id })} onChange={(id) => { const known = state.changes.some((c) => c.id === id); if (known) setPanel({ show: 'change', id }); return known; }} />}
            {show.show === 'usage' && <UsagePanel agents={agents} />}
            {(show.show === 'plans' || (show.show === 'plan' && show.id !== null && !plan)) && <PlanList plans={plans} agents={agents} onOpen={(id) => setPanel({ show: 'plan', id })} onAsk={() => setPanel({ show: 'new', role: 'project-manager' })} />}
            {show.show === 'plan' && (show.id === null || plan) && <PlanPanel key={show.id} plan={plan ?? null} agents={agents} onAgent={(id) => setPanel({ show: 'agent', id })} onSaved={(id) => setPanel({ show: 'plan', id })} />}
            {agent && show.show === 'agent' && <Inspector key={agent.id} agent={agent} label={label(agent, approvals)} approvals={approvals.filter((p) => p.agentId === agent.id)} changes={state.changes.filter((c) => c.agentId === agent.id)} live={live} typing={typing[agent.id] ?? ''} />}
            {change && <ChangePanel key={change.id} change={change} agent={agents.find((a) => a.id === change.agentId)} agents={agents} onShow={(m) => { setMarks(m); setView('graph'); }} />}
            {state.project && <button className="close quiet" onClick={() => setPanel(null)} aria-label="Close panel">Close</button>}
          </aside>
        )}
      </div>
      {state.project && <MergeLine state={state} onOpen={(id) => setPanel({ show: 'change', id })} onSettings={() => setPanel({ show: 'project' })} />}
    </div>
  );
}

export const App = () => <ReactFlowProvider><Workspace /></ReactFlowProvider>;
