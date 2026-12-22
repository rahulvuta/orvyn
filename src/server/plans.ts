import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { MAX_TASKS, overlaps, problems, steps, type Plan, type PlanSpec, type PlanTask, type TaskSpec, type Ties } from '../shared/plan.ts';
import type { Agent, Provider } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import type { Auto } from './auto.ts';
import { asData } from './data.ts';
import { asBudget, UserError, type Engine } from './engine.ts';
import type { Graph } from './graph.ts';
import type { Route } from './http.ts';
import { tool, type Tool } from './mcp.ts';
import type { Roles } from './roles.ts';
import { target } from './worktrees.ts';

const spec = z.object({
  goal: z.string().max(2000).describe('What is true for the user when everything is done'),
  risks: z.array(z.string().max(500)).max(10).default([]),
  tasks: z.array(z.object({
    id: z.string().max(40).describe('Short and lowercase, such as "cents"'),
    title: z.string().max(120),
    instructions: z.string().max(6000).describe('All its agent needs to know. It has not read this conversation.'),
    role: z.string().describe('The name of a role'),
    provider: z.enum(['claude', 'codex']).nullable().default(null).describe('Leave out unless it matters'),
    dependsOn: z.array(z.string()).max(MAX_TASKS).default([]).describe('Ids of tasks that must land first'),
    files: z.array(z.string().max(300)).max(30).default([]).describe('Files or folders it is expected to change'),
    acceptance: z.array(z.string().max(500)).max(10).describe('How anyone can tell it is done'),
    tests: z.string().max(1000).default('').describe('Which tests prove it'),
  })).max(40),
});

const OPEN: Plan['state'][] = ['proposed', 'running', 'paused'];
const active = (t: PlanTask) => t.state === 'running' || t.state === 'blocked';
const short = (s: string, n = 1500) => (s.length > n ? `${s.slice(0, n)}\n(cut here)` : s);

/** Agents and people propose plans. After the user approves one, this code starts its tasks in order; no model does. */
export class Plans {
  private engine: Engine;
  private db: DatabaseSync;
  private roles: Roles;
  private adapters: Record<Provider, Adapter>;
  private auto: Auto;
  private graph?: Graph;
  private reviewersOf: (agentId: string) => string[];

  constructor(o: { engine: Engine; db: DatabaseSync; roles: Roles; adapters: Record<Provider, Adapter>; auto: Auto; graph?: Graph; reviewersOf(agentId: string): string[] }) {
    this.engine = o.engine; this.db = o.db; this.roles = o.roles; this.adapters = o.adapters; this.auto = o.auto; this.graph = o.graph; this.reviewersOf = o.reviewersOf;
    this.db.exec('CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, data TEXT NOT NULL)');
    // Nothing continues by itself after a restart.
    for (const p of this.running()) this.save({ ...p, state: 'paused' });
    o.engine.plans = () => this.list();
    o.engine.planOver = (id) => {
      const plan = this.list().find((p) => p.budget && (p.state === 'running' || p.state === 'paused') && this.over(p) && this.members(p).has(id));
      return plan && `Reached the plan's budget of ${plan.budget!.toLocaleString('en-US')} tokens. Add more to the plan to let it go on.`;
    };
    // The engine ends every session when another repository opens.
    const before = o.engine.onProject;
    o.engine.onProject = () => { before(); const here = this.list(); for (const p of this.running()) if (!here.some((h) => h.id === p.id)) this.save({ ...p, state: 'paused' }); };
    o.engine.subscribe((m) => {
      if (m.kind !== 'event') return;
      const { agent, event, change } = m;
      if (event.type === 'change' && change?.state === 'landed') this.finish(agent.id, `Landed after passing the project's checks: ${change.summary}`);
      if (event.type === 'change' && change?.state === 'canceled') this.block(agent.id, `You canceled its change #${change.id}`);
      // Later, so that a reminder or a blocker is settled first.
      if (event.type === 'status') setImmediate(() => void this.follow(agent.id).catch((e) => console.error(e)));
      if (event.type === 'change' && change?.state === 'submitted') this.resume(agent.id);
    });
  }

  // --- reading and saving ---

  private read(where: string, value: string): Plan[] {
    return (this.db.prepare(`SELECT id, data FROM plans WHERE ${where} ORDER BY id`).all(value) as { id: number; data: string }[]).map((r) => ({ ...JSON.parse(r.data), id: r.id }));
  }

  /** The plans of the open project worth showing, oldest first. */
  // shortcut: reads every plan of the project on each status change, cache them if a project ever has hundreds.
  list(): Plan[] { return this.read("data ->> 'state' <> 'replaced' AND project = ?", this.engine.project()?.path ?? ''); }

  private running() { return this.read("data ->> 'state' = ?", 'running'); }

  private get(id: number): Plan {
    const plan = this.list().find((p) => p.id === id);
    if (!plan) throw new UserError('That plan was replaced or does not exist.');
    return plan;
  }

  private save(plan: Plan) {
    this.db.prepare('UPDATE plans SET data = ? WHERE id = ?').run(JSON.stringify(plan), plan.id);
    this.engine.announce({ kind: 'plans', plans: this.list() });
  }

  /** Changes one task and saves its plan. */
  private set(planId: number, taskId: string, change: Partial<PlanTask>): Plan {
    const plan = this.get(planId);
    const next = { ...plan, tasks: plan.tasks.map((t) => (t.id === taskId ? { ...t, ...change } : t)) };
    this.save(next);
    return next;
  }

  /** The unfinished task this agent works on. */
  private taskOf(agentId: string): { plan: Plan; task: PlanTask } | undefined {
    for (const plan of this.list()) if (plan.state === 'running' || plan.state === 'paused') {
      const task = plan.tasks.find((t) => t.agentId === agentId && active(t));
      if (task) return { plan, task };
    }
  }

  tasked(agentId: string) { return !!this.taskOf(agentId); }

  /** Its team finished a plan it proposed. */
  delegated(agentId: string) { return this.list().some((p) => p.agentId === agentId && p.state === 'done'); }

  private ledBy(agentId: string) { return this.list().find((p) => p.agentId === agentId && OPEN.includes(p.state)); }

  /** What an agent that proposed a plan is waiting for. */
  waiting(agentId: string) {
    const plan = this.ledBy(agentId);
    return plan && (plan.state === 'proposed' ? 'Waiting for you to approve its plan' : 'Waiting for its team');
  }

  // --- its token budget ---

  /** Everyone whose tokens count: the agents of its tasks, their reviewers and their own teams. Not the agent that proposed it. */
  private members(plan: Plan, found = new Set<string>()) {
    for (const id of [...plan.tasks.map((t) => t.agentId), ...plan.former ?? []]) if (id && !found.has(id)) {
      found.add(id);
      for (const r of this.reviewersOf(id)) found.add(r);
      for (const p of this.list()) if (p.agentId === id) this.members(p, found);
    }
    return found;
  }

  private used(plan: Plan) { return [...this.members(plan)].reduce((sum, id) => sum + this.engine.spent(id), 0); }

  private over(plan: Plan) { return plan.budget && this.used(plan) >= plan.budget ? `Reached its budget of ${plan.budget.toLocaleString('en-US')} tokens` : undefined; }

  /** Why it may not run: its own budget, or that of the plan its lead works for. */
  private stopped(plan: Plan) { return this.over(plan) ?? (plan.agentId ? this.engine.planOver(plan.agentId) : undefined); }

  /** Pauses it and the plans below it, and interrupts everyone in it. */
  private hold(plan: Plan, held: string) {
    this.save({ ...plan, state: 'paused', held });
    for (const id of this.members(plan)) {
      for (const p of this.list()) if (p.agentId === id && p.state === 'running') this.hold(p, held);
      this.engine.check(id);
    }
  }

  /** Runs a paused plan again, and what was held with it. */
  private go(plan: Plan) {
    if (this.stopped(plan)) return;
    this.save({ ...plan, state: 'running', held: undefined });
    for (const t of plan.tasks) if (active(t)) {
      if (!t.agentId) this.set(plan.id, t.id, { state: 'planned', detail: '' });
      else if (this.engine.agent(t.agentId).status === 'disconnected') this.engine.tell(t.agentId, 'Orvyn was closed while you worked. Look at what you already have, and finish the task.');
    }
    for (const id of this.members(plan)) {
      this.engine.resume(id);
      for (const p of this.list()) if (p.agentId === id && p.state === 'paused' && p.held) this.go(p);
    }
    this.tick(plan.id);
  }

  // --- proposing ---

  private check(input: unknown): PlanSpec {
    const read = spec.safeParse(input);
    if (!read.success) throw new UserError(`The plan was not accepted. ${read.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('. ')}`);
    const found = problems(read.data, this.roles.list().map((r) => r.name));
    if (found.length) throw new UserError(`The plan was not accepted.\n${found.map((p) => `- ${p}`).join('\n')}`);
    return read.data;
  }

  /** Only the user sets a `budget`. A new proposal keeps the one of the plan it replaces. */
  private propose(input: unknown, agentId: string | null, id?: number, budget?: number | null): Plan {
    const read = this.check(input);
    const plan: Plan = { ...read, id: id ?? 0, agentId, state: 'proposed', tasks: this.arrange(read, agentId, id).map((t) => ({ ...t, state: 'planned', detail: '', agentId: null, roleVersion: 0, result: '', retried: false })) };
    const old = agentId ? this.list().filter((p) => p.agentId === agentId && p.id !== id && ['proposed', 'returned'].includes(p.state)) : [];
    for (const p of old) this.save({ ...p, state: 'replaced' });
    plan.budget = budget === undefined ? old.at(-1)?.budget : budget;
    if (!id) plan.id = Number(this.db.prepare('INSERT INTO plans (project, data) VALUES (?, ?)').run(this.engine.project()!.path, '{}').lastInsertRowid);
    this.save(plan);
    return plan;
  }

  /** Places the cards below their parent, tasks that wait further down, in a free part of the canvas. */
  private arrange({ tasks }: PlanSpec, agentId: string | null, id?: number) {
    const depth = (id: string): number => Math.max(0, ...tasks.find((t) => t.id === id)!.dependsOn.map((d) => depth(d) + 1));
    const cards = [...this.engine.agents(), ...this.list().filter((p) => p.id !== id && ['proposed', 'running', 'paused'].includes(p.state)).flatMap((p) => p.tasks.filter((t) => !t.agentId))];
    const top = agentId ? this.engine.agent(agentId) : { x: 40, y: Math.max(-160, ...cards.map((c) => c.y)) };
    const across = new Map<number, number>();
    // Every second row stays free for the reviewers.
    const spots = tasks.map((t) => { const d = depth(t.id), n = across.get(d) ?? 0; across.set(d, n + 1); return { x: top.x + n * 380, y: top.y + 200 + d * 400 }; });
    let right = 0;
    while (spots.some((s) => cards.some((c) => Math.abs(c.x - s.x - right) < 300 && Math.abs(c.y - s.y) < 150))) right += 380;
    return tasks.map((t, i) => ({ ...t, x: spots[i].x + right, y: spots[i].y }));
  }

  tools: Record<string, Tool> = {
    propose_plan: tool({
      description: `Propose a plan for the user to approve. It starts nothing. Use the fewest tasks that make sense, at most ${MAX_TASKS}. Tasks that do not depend on each other run at the same time, so give them different files. Proposing again replaces your last proposal.`,
      input: spec.shape,
      run: async (agent, args) => {
        const now = this.ledBy(agent.id);
        if (now && now.state !== 'proposed') throw new UserError(`Your plan ${now.id} is already running. Wait until it ends, or ask the user to cancel it.`);
        const plan = this.propose(args, agent.id);
        return `Plan ${plan.id} is with the user.\n\n${this.order(plan.tasks, await this.ties(plan.tasks))}\n\nSay in one or two sentences what the plan does, then end your turn. You hear from Orvyn when it ends.`;
      },
    }),
  };

  /** Which tasks touch connected code. Never fails: the plan stands without it. */
  private async ties(tasks: Pick<TaskSpec, 'id' | 'files'>[]): Promise<Ties> {
    try {
      if (!this.graph) throw new UserError('There is no code graph yet.');
      await this.graph.refresh();
      return this.graph.ties(tasks);
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      return { ties: [], unknown: [], problem: e instanceof UserError ? e.message : 'The code graph could not be read.' };
    }
  }

  /** The same facts the user sees with the plan, for its author. */
  private order(tasks: TaskSpec[], { ties, unknown, problem }: Ties) {
    const open = overlaps(tasks, ties);
    return [
      `When its tasks start: ${steps(tasks).map((s) => s.map((t) => t.id).join(' and ')).join(', then ')}.`,
      open.length ? `${asData('These pairs may run at the same time, but touch connected code', open.map((t) => `- ${t.a} and ${t.b}: ${t.why}`).join('\n'))}\nIf one changes what the other relies on, let the other wait for it with dependsOn, and propose the plan again. If not, leave it.` : problem ? '' : 'Orvyn found no connected code between tasks that run at the same time.',
      unknown.length ? asData('Orvyn cannot tell for', unknown.map((u) => `- ${u.id}: ${u.files.length ? `${u.files.join(', ')} is not in the code graph` : 'it names no files'}`).join('\n')) : '',
      problem && `Orvyn cannot tell which tasks touch connected code. ${problem}`,
    ].filter(Boolean).join('\n\n');
  }

  // --- running ---

  private approve(plan: Plan) {
    const roles = this.roles.list();
    if (!this.engine.project()!.checkCommand && plan.tasks.some((t) => roles.find((r) => r.name === t.role)!.access === 'write')) throw new UserError('Set a check command for the repository first. Without one no task can land.');
    this.save({ ...plan, state: 'running', tasks: plan.tasks.map((t) => ({ ...t, roleVersion: roles.find((r) => r.name === t.role)!.version })) });
    if (this.idleLead(plan)) this.engine.mark(plan.agentId!, 'waiting', this.waiting(plan.agentId!)!);
    this.tick(plan.id);
  }

  /** Starts every task whose dependencies are done, and closes the plan when all are. */
  private tick(id: number) {
    const plan = this.get(id);
    // One that used up its budget with its last task is done, not paused.
    if (plan.state !== 'running' && !plan.held) return;
    if (plan.tasks.every((t) => t.state === 'done')) return this.close(plan);
    if (plan.held) return;
    for (const t of plan.tasks) if (t.state === 'planned' && t.dependsOn.every((d) => plan.tasks.find((x) => x.id === d)!.state === 'done')) void this.start(id, t.id);
  }

  /** Gives a task to an idle agent that did one it depends on, else to a new agent. */
  private async start(planId: number, taskId: string, only?: Provider) {
    const plan = this.set(planId, taskId, { state: 'running', detail: 'Starting', agentId: null });
    const task = plan.tasks.find((t) => t.id === taskId)!;
    // The user may cancel the plan or open another repository meanwhile.
    const still = () => { const now = this.list().find((p) => p.id === planId); return now?.state === 'running' && now.tasks.some((t) => t.id === taskId && t.state === 'running' && !t.agentId); };
    try {
      const role = this.roles.version(this.roles.list().find((r) => r.name === task.role)?.id ?? '', task.roleVersion);
      const wanted = only ?? task.provider ?? role.provider;
      const { commit } = await target(this.engine.project()!.path);
      const message = this.brief(plan, task);
      // Without a preference the two providers take turns, so that both limits last longer.
      const turn: Provider[] = plan.tasks.indexOf(task) % 2 ? ['codex', 'claude'] : ['claude', 'codex'];
      const pick = role.model === 'auto' ? await this.auto.pick({ task: this.headline(task), about: task.title, role, only: wanted, first: turn[0] }) : null;
      if (!still()) return;
      const known = this.get(planId).tasks.filter((t) => task.dependsOn.includes(t.id) && t.agentId && !only).map((t) => this.engine.agent(t.agentId!))
        .find((a) => a.status === 'completed' && a.roleId === role.id && a.roleVersion === role.version && (!wanted || a.provider === wanted) && !this.taskOf(a.id)
          && (!pick?.rule || (a.provider === pick.provider && a.model === pick.model)));
      if (known) {
        this.set(planId, taskId, { agentId: known.id, detail: '' });
        this.engine.assign(known.id, this.headline(task), message, commit);
        return;
      }
      let why = '';
      for (const provider of pick ? [pick.provider] : wanted ? [wanted] : turn) {
        const { problem, models } = pick ? { problem: null, models: [{ id: pick.model }] } : await this.adapters[provider].check();
        const model = (role.provider === provider && models.find((m) => m.id === role.model)) || models[0];
        if (problem || !model) { why ||= problem ?? `${provider} offers no model.`; continue; }
        if (!still()) return;
        const agentId = await this.engine.createAgent({ provider, model: model.id, role, task: this.headline(task), message, base: commit, at: { x: task.x, y: task.y }, chosen: pick?.reason });
        this.set(planId, taskId, { agentId, detail: '' });
        return;
      }
      throw new UserError(why);
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      if (still()) this.set(planId, taskId, { state: 'blocked', detail: `It could not start: ${(e as Error).message}` });
    }
  }

  /** The file names also decide which code the agent's context pack must hold. */
  private headline(t: PlanTask) { return [t.title, t.instructions, t.files.length ? `Files: ${t.files.join(', ')}` : ''].filter(Boolean).join('\n\n'); }

  private brief(plan: Plan, t: PlanTask) {
    const done = plan.tasks.filter((x) => t.dependsOn.includes(x.id));
    return [
      `This is one task of a plan the user approved. The goal of the whole plan: ${plan.goal}\n\nDo only your task. Other agents have the rest, and what they have not landed is not in your files. Build on the code as it is now, even if the goal says it will change: your change must pass the tests on its own. If code you use changes later, Orvyn tells you.`,
      this.headline(t),
      `It is done when:\n${t.acceptance.map((a) => `- ${a}`).join('\n')}`,
      t.tests && `Tests: ${t.tests}`,
      ...done.map((d) => `"${d.title}" is finished, and you can see its code.${d.result ? ` ${asData('Its result', short(d.result))}` : ''}`),
    ].filter(Boolean).join('\n\n');
  }

  /** Reacts to what a task's agent is doing now. */
  private async follow(agentId: string) {
    for (const p of this.list()) if (p.state === 'running') { const why = this.over(p); if (why) this.hold(p, why); }
    const agent = this.engine.agent(agentId);
    if (agent.status === 'canceled') { const led = this.ledBy(agentId); if (led) this.cancel(led); }
    const found = this.taskOf(agentId);
    if (!found) return;
    const { plan, task } = found;
    if (agent.status === 'canceled') this.block(agentId, `${agent.name} was stopped`);
    else if (agent.status === 'blocked') this.block(agentId, agent.activity);
    else if (['failed', 'disconnected'].includes(agent.status)) {
      if (task.retried || plan.state !== 'running') return this.block(agentId, agent.activity);
      this.set(plan.id, task.id, { retried: true, detail: 'Trying once more after a failure' });
      this.engine.tell(agentId, 'Your last turn failed. Look at what you already have, and finish the task.');
    } else if (['queued', 'running'].includes(agent.status)) this.resume(agentId);
    else if (agent.status === 'completed' && (!this.canSubmit(agent) || await this.leftToTeam(agent))) this.finish(agentId, this.lastWords(agentId));
  }

  private resume(agentId: string) {
    const found = this.taskOf(agentId);
    if (found?.task.state === 'blocked') this.set(found.plan.id, found.task.id, { state: 'running', detail: '' });
  }

  /** A lead whose team did all of its task has nothing to land itself. */
  private async leftToTeam(a: Agent) { return this.delegated(a.id) && !this.engine.lastChange(a.id) && await this.engine.changes(a.id) === '' && this.engine.agent(a.id).status === 'completed'; }

  private canSubmit(a: Agent) { return a.access === 'write' && this.roles.version(a.roleId, a.roleVersion).tools.includes('submit_change'); }

  private lastWords(agentId: string) { return this.engine.history(agentId).findLast((e) => e.type === 'text')?.data.text ?? ''; }

  private block(agentId: string, detail: string) {
    const found = this.taskOf(agentId);
    if (!found || (found.task.state === 'blocked' && found.task.detail === detail)) return;
    const plan = this.set(found.plan.id, found.task.id, { state: 'blocked', detail });
    this.report(plan, `${this.engine.agent(agentId).name} is blocked on "${found.task.title}": ${detail}`);
  }

  private finish(agentId: string, result: string) {
    const found = this.taskOf(agentId);
    if (found) this.done(found.plan.id, found.task.id, result);
  }

  private done(planId: number, taskId: string, result: string) {
    const plan = this.set(planId, taskId, { state: 'done', detail: '', result });
    const task = plan.tasks.find((t) => t.id === taskId)!;
    this.report(plan, `"${task.title}" is done.\n\n${asData('Its result', short(result))}`);
    this.tick(planId);
  }

  /** Tells the parent without waking it: a turn for every step would cost the user usage for nothing. */
  private report(plan: Plan, text: string, wake = false) {
    if (plan.agentId && this.engine.agent(plan.agentId).status !== 'canceled') this.engine.tell(plan.agentId, text, undefined, wake);
  }

  private close(plan: Plan) {
    this.save({ ...plan, state: 'done', held: undefined });
    if (!plan.agentId || this.engine.agent(plan.agentId).status === 'canceled') return;
    const lead = plan.agentId;
    void target(this.engine.project()!.path).then(({ commit }) => this.engine.tell(lead,
      `Every task of your plan is done, and your worktree now has the landed code.\n\n${this.taskOf(lead) ? 'Check that it all fits together and finish what is left of your own task. If nothing is left, say in one or two sentences what your team did.' : 'Tell the user in a few sentences what now works and what is still open. Do not propose a new plan unless the user asks for one.'}`, commit)).catch((e) => console.error(e));
  }

  /** Stops the agents of unfinished tasks and everyone working for them. Finished work stays. */
  private cancel(plan: Plan) {
    if (!OPEN.includes(plan.state)) throw new UserError('This plan is not running.');
    const left = plan.tasks.filter((t) => t.state !== 'done');
    this.save({ ...plan, state: 'canceled', tasks: plan.tasks.map((t) => (t.state === 'done' ? t : { ...t, state: 'canceled', detail: '' })) });
    for (const { agentId } of left) if (agentId) this.dismiss(agentId);
    const kept = plan.tasks.filter((t) => t.state === 'done').map((t) => t.title);
    this.report(plan, `The user canceled the plan. Finished and kept: ${kept.join(', ') || 'nothing'}. Not finished: ${left.map((t) => t.title).join(', ')}.`, !!plan.agentId && this.tasked(plan.agentId));
    if (this.idleLead(plan)) this.engine.mark(plan.agentId!, 'completed', 'You canceled its plan');
  }

  /** The parent ended its turn and waits for this plan. */
  private idleLead({ agentId }: Plan) { return !!agentId && this.engine.agent(agentId).status === 'waiting' && this.engine.expects(agentId); }

  private dismiss(agentId: string) {
    const led = this.ledBy(agentId);
    if (led) this.cancel(led);
    const c = this.engine.lastChange(agentId);
    if (c && ['submitted', 'validating', 'awaiting', 'blocked'].includes(c.state)) this.engine.setChange(c.id, { state: 'canceled' }, 'Canceled with its plan');
    for (const id of [...this.reviewersOf(agentId), agentId]) this.engine.stop(id);
  }

  // --- what the user can do ---

  routes: Route = async (method, [area, id, action, taskId], body) => {
    if (area === 'plans' && method === 'GET' && action === 'used') return { used: this.used(this.get(Number(id))) };
    if (area !== 'plans' || method !== 'POST') return;
    if (!this.engine.project()) throw new UserError('Open a repository first.');
    const budget = body.budget === undefined ? undefined : asBudget(body.budget);
    if (!id) return this.propose(body, null, undefined, budget);
    if (id === 'ties') {
      if (!Array.isArray(body.tasks)) throw new UserError('Send the tasks.');
      return this.ties(body.tasks.slice(0, 40).map((t: any) => ({ id: String(t?.id), files: Array.isArray(t?.files) ? t.files.filter((f: unknown) => typeof f === 'string' && f.trim()).slice(0, 30) : [] })));
    }
    const plan = this.get(Number(id));
    const edited = () => this.propose(body, plan.agentId, plan.id, budget === undefined ? plan.budget : budget);
    const proposed = () => { if (!['proposed', 'returned'].includes(plan.state)) throw new UserError('This plan was already approved or canceled.'); };
    switch (action) {
      case undefined: proposed(); return edited();
      // What is approved is what the user saw, so it comes along and is saved first.
      case 'approve': proposed(); this.approve(edited()); return {};
      case 'return': {
        proposed();
        if (!plan.agentId) throw new UserError('You wrote this plan, so change it here.');
        if (typeof body.text !== 'string' || !body.text.trim()) throw new UserError('Say what should change.');
        this.engine.message(plan.agentId, `About your plan ${plan.id}: ${body.text.trim()}\n\nPropose the changed plan with propose_plan.`);
        this.save({ ...plan, state: 'returned' });
        return {};
      }
      case 'cancel': this.cancel(plan.state === 'returned' ? { ...plan, state: 'proposed' } : plan); return {};
      case 'continue': {
        if (plan.state !== 'paused') throw new UserError('This plan is not paused.');
        const why = this.stopped(plan);
        if (why) throw new UserError(`${why.split('.')[0]}. Add more tokens first.`);
        this.go(plan);
        return {};
      }
      case 'budget': {
        if (budget === undefined) throw new UserError('Say how many tokens.');
        if (!OPEN.includes(plan.state) && plan.state !== 'returned') throw new UserError('This plan has ended.');
        const next = { ...plan, budget };
        this.save(next);
        const why = this.stopped(next);
        if (why && next.state === 'running') this.hold(next, why);
        else if (!why && next.held) this.go(next);
        return {};
      }
      case 'done': case 'reassign': {
        const task = plan.tasks.find((t) => t.id === taskId);
        if (plan.state !== 'running' || task?.state !== 'blocked') throw new UserError('Only a blocked task of a running plan can be changed.');
        if (action === 'done') { this.done(plan.id, task.id, 'The user marked it as done.'); return {}; }
        if (body.provider !== 'claude' && body.provider !== 'codex') throw new UserError('Choose Claude or Codex.');
        const old = task.agentId;
        if (old) this.save({ ...plan, former: [...plan.former ?? [], old] });
        this.set(plan.id, task.id, { agentId: null, retried: false });
        if (old) this.dismiss(old);
        void this.start(plan.id, task.id, body.provider);
        return {};
      }
    }
  };
}
