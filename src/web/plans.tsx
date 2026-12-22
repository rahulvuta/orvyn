import type { Edge, Node, NodeProps } from '@xyflow/react';
import { useEffect, useState } from 'react';
import { overlaps, problems, type Plan, type PlanSpec, type PlanTask, type TaskSpec } from '../shared/plan.ts';
import type { Agent, Link, Provider, Role } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';
import { Anchors, arrow } from './links.tsx';
import { NAMES, useAction } from './panels.tsx';

export const isOpen = (p: Plan) => ['proposed', 'returned', 'running', 'paused'].includes(p.state);

export function planLabel(p: Plan): Label {
  switch (p.state) {
    case 'proposed': return { text: 'Needs approval', tone: 'needs' };
    case 'returned': return { text: 'Sent back', tone: 'idle' };
    case 'running': return p.tasks.some((t) => t.state === 'blocked') ? { text: 'Blocked', tone: 'bad' } : { text: 'Running', tone: 'working' };
    case 'paused': return { text: 'Paused', tone: 'needs' };
    case 'done': return { text: 'Done', tone: 'done' };
    case 'canceled': case 'replaced': return { text: 'Canceled', tone: 'idle' };
  }
}

const TASK: Record<PlanTask['state'], Label> = {
  planned: { text: 'Planned', tone: 'idle' }, running: { text: 'Running', tone: 'working' }, done: { text: 'Done', tone: 'done' }, blocked: { text: 'Blocked', tone: 'bad' }, canceled: { text: 'Canceled', tone: 'idle' },
};

const after = (t: TaskSpec, tasks: TaskSpec[]) => t.dependsOn.map((d) => tasks.find((x) => x.id === d)?.title || d).join(', ');

// --- on the canvas ---

export type PlannedNode = Node<{ plan: Plan; task: PlanTask }, 'planned'>;

const planned = (p: Plan) => (isOpen(p) ? p.tasks.filter((t) => !t.agentId) : []);
const nodeId = (p: Plan, t: PlanTask) => t.agentId ?? `plan:${p.id}:${t.id}`;

/** Tasks that no agent has yet. */
export function plannedNodes(plans: Plan[]): PlannedNode[] {
  return plans.flatMap((p) => planned(p).map((t): PlannedNode => ({ id: nodeId(p, t), type: 'planned', position: { x: t.x, y: t.y }, draggable: false, data: { plan: p, task: t }, ariaLabel: `Planned task: ${t.title}, ${t.role}` })));
}

export function PlannedCard({ data: { plan, task: t } }: NodeProps<PlannedNode>) {
  const tag = TASK[t.state];
  return (
    <div className="session planned" data-tone={tag.tone}>
      <div className="session-title"><strong>{t.role}</strong><small>{t.provider ? NAMES[t.provider] : 'Either provider'}</small><span className="grow" /><span className="status" data-tone={tag.tone}>{tag.text}</span></div>
      <p className="session-task">{t.title}</p>
      <p className="session-line">{t.detail || (t.dependsOn.length ? `After: ${after(t, plan.tasks)}` : plan.state === 'running' ? 'Starting' : 'Starts when you approve')}</p>
      <Anchors />
    </div>
  );
}

/** A solid line from an agent to everyone who works on a plan it proposed. */
export function teamEdges(plans: Plan[]): Edge[] {
  const found = new Map<string, Edge>();
  for (const p of plans) for (const t of p.tasks) {
    if (!p.agentId || (!t.agentId && !planned(p).includes(t))) continue;
    const target = nodeId(p, t), id = `team:${p.agentId}:${target}`;
    found.set(id, { id, source: p.agentId, target, type: 'team', focusable: false, selectable: false, markerEnd: arrow('team'), data: { plan: p.id, label: `Subagent: ${t.title}` } });
  }
  return [...found.values()];
}

/** Everyone below an agent: its team, their teams, and those who review their work. */
export function teamOf(id: string, plans: Plan[], links: Link[]): Set<string> {
  const edges = teamEdges(plans), team = new Set<string>();
  const add = (lead: string) => { for (const { source, target } of edges) if (source === lead && !team.has(target)) { team.add(target); add(target); } };
  add(id);
  for (const l of links) if (l.kind === 'review' && team.has(l.to)) team.add(l.from);
  team.delete(id);
  return team;
}

// --- the panel ---

/** Every plan as one tile: what it is for and how far it is. */
export function PlanStrip({ plans, agents, onOpen }: { plans: Plan[]; agents: Agent[]; onOpen(id: number): void }) {
  if (!plans.length) return null;
  return (
    <div className="plans" role="list" aria-label="Plans">
      {plans.toReversed().map((p) => {
        const tag = planLabel(p), done = p.tasks.filter((t) => t.state === 'done').length;
        return (
          <button role="listitem" className="plan" key={p.id} data-tone={tag.tone} onClick={() => onOpen(p.id)}>
            <strong>{p.goal}</strong>
            <span className="track" aria-hidden="true"><i style={{ width: `${(done / Math.max(1, p.tasks.length)) * 100}%` }} /></span>
            <span className="row"><small className="grow">{done} of {p.tasks.length} done, by {agents.find((a) => a.id === p.agentId)?.name ?? 'you'}</small><span className="status" data-tone={tag.tone}>{tag.text}</span></span>
          </button>
        );
      })}
    </div>
  );
}

/** What is waiting for the user in a plan. */
export function PlanCards({ plans, agents, onOpen }: { plans: Plan[]; agents: Agent[]; onOpen(id: number): void }) {
  return plans.map((p) => (
    <article key={p.id} className="approval">
      <p>{p.state === 'proposed' ? p.agentId ? <><strong>{agents.find((a) => a.id === p.agentId)?.name}</strong> proposed a plan</> : 'Your plan has not started' : p.state === 'paused' ? 'A plan is paused, because Orvyn was closed or another repository was open' : 'A plan is blocked'}</p>
      <p>{p.goal}</p>
      {p.tasks.filter((t) => t.state === 'blocked').map((t) => <p key={t.id} className="muted">{t.title}: {t.detail}</p>)}
      <div className="row"><button className="needs" onClick={() => onOpen(p.id)}>Open the plan</button></div>
    </article>
  ));
}
export const needsYou = (p: Plan) => p.state === 'proposed' || p.state === 'paused' || (p.state === 'running' && p.tasks.some((t) => t.state === 'blocked'));

export function PlanPanel({ template, plan, agents, onAgent, onSaved, onCopy }: { onCopy(id: number): void; template?: Plan; plan: Plan | null; agents: Agent[]; onAgent(id: string): void; onSaved(id: number): void }) {
  return !plan || plan.state === 'proposed' || plan.state === 'returned' ? <Editor template={template} plan={plan} agents={agents} onSaved={onSaved} /> : <Running plan={plan} agents={agents} onAgent={onAgent} onCopy={onCopy} />;
}

function Running({ plan, agents, onAgent, onCopy }: { onCopy(id: number): void; plan: Plan; agents: Agent[]; onAgent(id: string): void }) {
  const { busy, run, error } = useAction();
  const act = (path: string, body = {}) => run(() => post(`plans/${plan.id}/${path}`, body));
  const tag = planLabel(plan);
  const lead = agents.find((a) => a.id === plan.agentId);
  const left = plan.tasks.filter((t) => t.state !== 'done').length;
  return (
    <section className="scroll">
      <h2>Plan <span className="status" data-tone={tag.tone}>{tag.text}</span></h2>
      <p>{plan.goal}</p>
      <p className="muted">{lead ? <>Proposed by {lead.name}, which hears how it goes. </> : 'You wrote it. '}{plan.state === 'canceled' && 'Finished tasks were kept.'}</p>
      {plan.state === 'paused' && <div className="row"><button className="needs" disabled={busy} onClick={() => act('continue')}>Continue the plan</button></div>}
      {error}
      <ul className="roles">
        {plan.tasks.map((t) => {
          const agent = agents.find((a) => a.id === t.agentId);
          const other: Provider = agent?.provider === 'claude' ? 'codex' : 'claude';
          return (
            <li key={t.id}>
              <p><strong>{t.title}</strong> <span className="status" data-tone={TASK[t.state].tone}>{TASK[t.state].text}</span></p>
              <p className="muted">{t.role}{agent && `, ${agent.name}`}{t.dependsOn.length > 0 && `, after ${after(t, plan.tasks)}`}</p>
              {(t.detail || t.result) && <p className="role-text">{t.detail || t.result}</p>}
              <div className="row">
                {agent && <button onClick={() => onAgent(agent.id)}>Open {agent.name}</button>}
                {t.state === 'blocked' && plan.state === 'running' && <>
                  <button disabled={busy} onClick={() => { if (!agent || confirm(`Stop ${agent.name} and start over with a new agent? What it wrote is kept in its worktree but not used.`)) void act(`reassign/${t.id}`, { provider: other }); }}>Give it to {NAMES[other]}</button>
                  <button disabled={busy} onClick={() => act(`done/${t.id}`)}>Mark as done</button>
                </>}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="row"><button onClick={() => onCopy(plan.id)}>Use as template</button>{(plan.state === 'running' || plan.state === 'paused') && <button className="danger" disabled={busy} onClick={() => { if (confirm(`Cancel this plan? The agents of ${left} unfinished ${left === 1 ? 'task' : 'tasks'} are stopped for good. Finished work is kept.`)) void act('cancel'); }}>Cancel plan</button>}</div>
    </section>
  );
}

const lines = (text: string) => text.split('\n');
const tidy = (list: string[]) => list.map((s) => s.trim()).filter(Boolean);
const blank = (id: string): TaskSpec => ({ id, title: '', instructions: '', role: 'Worker', provider: null, dependsOn: [], files: [], acceptance: [], tests: '' });

/** The plan as it will run. Whatever is shown here when you approve is what starts. */
function Editor({ template,plan, agents, onSaved }: { template?:Plan; plan: Plan | null; agents: Agent[]; onSaved(id: number): void }) {
  const [d, setD] = useState<PlanSpec>(plan ?? template ?? { goal: '', risks: [], tasks: [blank('task-1')] });
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [text, setText] = useState('');
  const { busy, run, error } = useAction();
  const loading = useAction();
  useEffect(() => { void loading.run(async () => setRoles((await get<{ roles: Role[] }>('roles')).roles)); }, []);
  const set = (id: string, change: Partial<TaskSpec>) => setD((old) => ({ ...old, tasks: old.tasks.map((t) => (t.id === id ? { ...t, ...change } : t)) }));
  const spec: PlanSpec = {
    goal: d.goal, risks: tidy(d.risks),
    tasks: d.tasks.map(({ id, title, instructions, role, provider, dependsOn, files, acceptance, tests }) => ({ id, title, instructions, role, provider, dependsOn, files: tidy(files), acceptance: tidy(acceptance), tests })),
  };
  const wrong = roles ? problems(spec, roles.map((r) => r.name)) : [];
  const lead = agents.find((a) => a.id === plan?.agentId);
  const add = () => setD((old) => { let n = old.tasks.length + 1; while (old.tasks.some((t) => t.id === `task-${n}`)) n++; return { ...old, tasks: [...old.tasks, blank(`task-${n}`)] }; });
  const drop = (id: string) => setD((old) => ({ ...old, tasks: old.tasks.filter((t) => t.id !== id).map((t) => ({ ...t, dependsOn: t.dependsOn.filter((x) => x !== id) })) }));
  const save = async () => (await post<Plan>(plan ? `plans/${plan.id}` : 'plans', spec)).id;
  return (
    <section className="scroll">
      <h2>{plan ? 'Review the plan' : 'Write a plan'}</h2>
      {plan && <p className="muted">{lead ? `Proposed by ${lead.name}. ` : ''}Nothing has started. You can change anything here first.</p>}
      {plan?.state === 'returned' && <p>You asked {lead?.name ?? 'its author'} for changes. Its next proposal replaces this one.</p>}
      <label>Goal<textarea rows={3} value={d.goal} onChange={(e) => setD({ ...d, goal: e.target.value })} placeholder="What is true when everything is done" autoFocus={!plan} /></label>
      <h3>Tasks</h3>
      {d.tasks.map((t) => {
        const role = roles?.find((r) => r.name === t.role);
        return (
          <details key={t.id} className="task" open={!plan}>
            <summary><strong>{t.title || 'New task'}</strong><br /><span className="muted">{t.role}{role && (role.access === 'read' ? ', read-only' : ', may edit files')}{t.provider && `, ${NAMES[t.provider]}`}{t.dependsOn.length > 0 && `, after ${after(t, d.tasks)}`}</span></summary>
            <label>Title<input value={t.title} maxLength={120} onChange={(e) => set(t.id, { title: e.target.value })} /></label>
            <label>What to do<textarea rows={5} value={t.instructions} onChange={(e) => set(t.id, { instructions: e.target.value })} /></label>
            <label>It is done when<textarea rows={3} value={t.acceptance.join('\n')} onChange={(e) => set(t.id, { acceptance: lines(e.target.value) })} placeholder="One result per line" /></label>
            <label>Files it is expected to change<textarea rows={2} className="code" spellCheck={false} value={t.files.join('\n')} onChange={(e) => set(t.id, { files: lines(e.target.value) })} placeholder="One path per line" /></label>
            <label>Tests<input value={t.tests} onChange={(e) => set(t.id, { tests: e.target.value })} /></label>
            <label>Role<select value={t.role} onChange={(e) => set(t.id, { role: e.target.value })}>{!role && <option>{t.role}</option>}{roles?.map((r) => <option key={r.id}>{r.name}</option>)}</select></label>
            <label>Provider<select value={t.provider ?? ''} onChange={(e) => set(t.id, { provider: (e.target.value || null) as Provider | null })}><option value="">Either</option><option value="claude">{NAMES.claude}</option><option value="codex">{NAMES.codex}</option></select></label>
            {d.tasks.length > 1 && <fieldset className="stack"><legend>Starts after</legend>
              {d.tasks.filter((x) => x.id !== t.id).map((x) => <label key={x.id} className="choice"><input type="checkbox" checked={t.dependsOn.includes(x.id)} onChange={(e) => set(t.id, { dependsOn: e.target.checked ? [...t.dependsOn, x.id] : t.dependsOn.filter((y) => y !== x.id) })} />{x.title || x.id}</label>)}
            </fieldset>}
            {d.tasks.length > 1 && <div className="row"><button type="button" className="danger" onClick={() => drop(t.id)}>Remove task</button></div>}
          </details>
        );
      })}
      <div className="row"><button type="button" onClick={add}>Add task</button></div>
      <label>Risks<textarea rows={Math.max(2, d.risks.length)} value={d.risks.join('\n')} onChange={(e) => setD({ ...d, risks: lines(e.target.value) })} placeholder="One per line" /></label>
      {overlaps(spec.tasks).map((o) => <p key={o.a + o.b} className="warn">{o.a} and {o.b} run at the same time and both name {o.files.join(', ')}. The second to land may be blocked. Let one start after the other to avoid that.</p>)}
      {wrong.length > 0 && <ul className="wrong">{wrong.map((p) => <li key={p}>{p}</li>)}</ul>}
      {loading.error}{error}
      <div className="row">
        <button className="needs" disabled={busy || !roles || wrong.length > 0} onClick={() => run(async () => { const id = plan?.id ?? await save(); await post(`plans/${id}/approve`, spec); onSaved(id); })}>Approve and start</button>
        <button disabled={busy || !roles || wrong.length > 0} onClick={() => run(async () => onSaved(await save()))}>Save</button>
        {plan && <button className="danger" disabled={busy} onClick={() => run(() => post(`plans/${plan.id}/cancel`))}>Discard</button>}
      </div>
      {lead && lead.status !== 'canceled' && plan?.state === 'proposed' && <form className="submit" onSubmit={(e) => { e.preventDefault(); void run(() => post(`plans/${plan.id}/return`, { text })); }}>
        <label>Or ask {lead.name} for changes<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="row"><button disabled={busy || !text.trim()}>Send back</button></div>
      </form>}
    </section>
  );
}
