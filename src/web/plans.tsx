import type { Edge, Node, NodeProps } from '@xyflow/react';
import { useEffect, useState } from 'react';
import { before, overlaps, problems, steps, type Plan, type PlanSpec, type PlanTask, type TaskSpec, type Ties } from '../shared/plan.ts';
import type { Agent, Link, Provider, Role } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';
import { Anchors, arrow } from './links.tsx';
import { Budget, BudgetField, budgetOf, BudgetReached, usePlanUse } from './budget.tsx';
import { count, NAMES, useAction } from './panels.tsx';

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
  const budget = plan.budget ?? null, used = usePlanUse(plan.id, budget, agents);
  const live = plan.state === 'running' || plan.state === 'paused';
  const cancel = () => { if (confirm(`Cancel this plan? The agents of ${left} unfinished ${left === 1 ? 'task' : 'tasks'} are stopped for good. Finished work is kept.`)) void act('cancel'); };
  return (
    <section className="scroll">
      <h2>Plan <span className="status" data-tone={tag.tone}>{tag.text}</span></h2>
      <p>{plan.goal}</p>
      <p className="muted">{lead ? <>Proposed by {lead.name}, which hears how it goes. </> : 'You wrote it. '}{plan.state === 'canceled' && 'Finished tasks were kept.'}</p>
      {plan.state === 'paused' && !plan.held && <div className="row"><button className="needs" disabled={busy} onClick={() => act('continue')}>Continue the plan</button></div>}
      {live && plan.held && (budget !== null && used >= budget
        ? <BudgetReached path={`plans/${plan.id}`} budget={budget} used={used} who="This plan"><button disabled={busy} onClick={cancel}>Cancel the plan</button></BudgetReached>
        : <p className="warn">{plan.held}</p>)}
      {live && <Budget path={`plans/${plan.id}`} budget={budget} used={used} />}
      {error}
      <ul className="roles">
        {plan.tasks.map((t) => {
          const agent = agents.find((a) => a.id === t.agentId);
          const state = plan.held && t.state === 'running' ? planLabel(plan) : TASK[t.state];
          const other: Provider = agent?.provider === 'claude' ? 'codex' : 'claude';
          return (
            <li key={t.id}>
              <p><strong>{t.title}</strong> <span className="status" data-tone={state.tone}>{state.text}</span></p>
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
      <div className="row"><button onClick={() => onCopy(plan.id)}>Use as template</button>{live && <button className="danger" disabled={busy} onClick={cancel}>Cancel plan</button>}</div>
    </section>
  );
}

const lines = (text: string) => text.split('\n');
const tidy = (list: string[]) => list.map((s) => s.trim()).filter(Boolean);
const blank = (id: string): TaskSpec => ({ id, title: '', instructions: '', role: 'Worker', provider: null, dependsOn: [], files: [], acceptance: [], tests: '' });

/** What starts together, and which of those tasks touch connected code. `after` lets the first task wait for the second. */
function Order({ tasks, after }: { tasks: TaskSpec[]; after(b: string, a: string): void }) {
  const [found, setFound] = useState<Ties | null>(null);
  const files = JSON.stringify(tasks.map(({ id, files }) => ({ id, files })));
  useEffect(() => {
    let gone = false;
    const timer = setTimeout(() => void post<Ties>('plans/ties', { tasks: JSON.parse(files) }).then((t) => { if (!gone) setFound(t); }, (e: Error) => { if (!gone) setFound({ ties: [], unknown: [], problem: e.message }); }), 300);
    return () => { gone = true; clearTimeout(timer); };
  }, [files]);
  if (tasks.some((t) => before(tasks, t.id).has(t.id))) return null; // they wait for each other, which is said below
  const name = (id: string) => tasks.find((t) => t.id === id)?.title || id;
  const open = overlaps(tasks, found?.ties);
  const unknown = found?.unknown.filter((u) => tasks.some((t) => t.id === u.id)) ?? [];
  return (
    <section className="order" aria-live="polite">
      <h3>What runs together</h3>
      <ol>{steps(tasks).map((group) => <li key={group[0].id}>{group.map((t) => <span key={t.id} data-tied={open.some((o) => o.a === t.id || o.b === t.id)}>{name(t.id)}</span>)}</li>)}</ol>
      {open.length > 0 && <ul className="warn">{open.map((o) => (
        <li key={`${o.a} ${o.b}`}>
          <p><strong>{name(o.a)}</strong> and <strong>{name(o.b)}</strong><br />{o.why}</p>
          <button type="button" title={`${name(o.b)} starts when ${name(o.a)} has landed`} aria-label={`Run in order: ${name(o.a)}, then ${name(o.b)}`} onClick={() => after(o.b, o.a)}>Run in order</button>
        </li>
      ))}</ul>}
      <small>
        {!found ? 'Looking for connected code…' : found.problem ? `Orvyn cannot tell which tasks touch connected code. ${found.problem}` : open.length ? 'Marked tasks may run at the same time but touch connected code, so one can block the other when it lands.' : 'Orvyn found no connected code between tasks that run at the same time.'}
        {unknown.map((u) => ` It cannot tell for “${name(u.id)}”: ${u.files.length ? `${u.files.join(', ')} ${u.files.length > 1 ? 'are' : 'is'} not in the code graph` : 'it names no files'}.`)}
      </small>
    </section>
  );
}

/** The plan as it will run. Whatever is shown here when you approve is what starts. */
function Editor({ template,plan, agents, onSaved }: { template?:Plan; plan: Plan | null; agents: Agent[]; onSaved(id: number): void }) {
  const [d, setD] = useState<PlanSpec>(plan ?? template ?? { goal: '', risks: [], tasks: [blank('task-1')] });
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [text, setText] = useState('');
  const [budget, setBudget] = useState(() => { const b = (plan ?? template)?.budget; return b ? count(b) : ''; });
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
  const save = async () => (await post<Plan>(plan ? `plans/${plan.id}` : 'plans', { ...spec, budget: budgetOf(budget) })).id;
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
            <label>Provider<select value={t.provider ?? ''} onChange={(e) => set(t.id, { provider: (e.target.value || null) as Provider | null })}><option value="">{role?.model === 'auto' && !role.provider ? 'Auto' : 'Either'}</option><option value="claude">{NAMES.claude}</option><option value="codex">{NAMES.codex}</option></select></label>
            {d.tasks.length > 1 && <fieldset className="stack"><legend>Starts after</legend>
              {d.tasks.filter((x) => x.id !== t.id).map((x) => <label key={x.id} className="choice"><input type="checkbox" checked={t.dependsOn.includes(x.id)} onChange={(e) => set(t.id, { dependsOn: e.target.checked ? [...t.dependsOn, x.id] : t.dependsOn.filter((y) => y !== x.id) })} />{x.title || x.id}</label>)}
            </fieldset>}
            {d.tasks.length > 1 && <div className="row"><button type="button" className="danger" onClick={() => drop(t.id)}>Remove task</button></div>}
          </details>
        );
      })}
      <div className="row"><button type="button" onClick={add}>Add task</button></div>
      <label>Risks<textarea rows={Math.max(2, d.risks.length)} value={d.risks.join('\n')} onChange={(e) => setD({ ...d, risks: lines(e.target.value) })} placeholder="One per line" /></label>
      {spec.tasks.length > 1 && <Order tasks={spec.tasks} after={(b, a) => set(b, { dependsOn: [...d.tasks.find((t) => t.id === b)!.dependsOn, a] })} />}
      {wrong.length > 0 && <ul className="wrong">{wrong.map((p) => <li key={p}>{p}</li>)}</ul>}
      <BudgetField plan text={budget} onChange={setBudget} />
      {loading.error}{error}
      <div className="row">
        <button className="needs" disabled={busy || !roles || wrong.length > 0 || budgetOf(budget) === undefined} onClick={() => run(async () => { const id = plan?.id ?? await save(); await post(`plans/${id}/approve`, { ...spec, budget: budgetOf(budget) }); onSaved(id); })}>Approve and start</button>
        <button disabled={busy || !roles || wrong.length > 0 || budgetOf(budget) === undefined} onClick={() => run(async () => onSaved(await save()))}>Save</button>
        {plan && <button className="danger" disabled={busy} onClick={() => run(() => post(`plans/${plan.id}/cancel`))}>Discard</button>}
      </div>
      {lead && lead.status !== 'canceled' && plan?.state === 'proposed' && <form className="submit" onSubmit={(e) => { e.preventDefault(); void run(() => post(`plans/${plan.id}/return`, { text })); }}>
        <label>Or ask {lead.name} for changes<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="row"><button disabled={busy || !text.trim()}>Send back</button></div>
      </form>}
    </section>
  );
}
