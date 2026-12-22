import type { Provider } from './types.ts';

export type TaskSpec = {
  /** Short, such as "cents". Other tasks name it in `dependsOn`. */
  id: string;
  title: string;
  instructions: string;
  /** The name of a role. What the agent may do comes from there, never from the plan. */
  role: string;
  provider: Provider | null;
  dependsOn: string[];
  files: string[];
  acceptance: string[];
  tests: string;
};

export type PlanSpec = { goal: string; risks: string[]; tasks: TaskSpec[] };

export type PlanTask = TaskSpec & {
  /** `done` means landed, or answered if its role cannot edit files. */
  state: 'planned' | 'running' | 'done' | 'blocked' | 'canceled';
  detail: string;
  agentId: string | null;
  /** The version of the role you approved. */
  roleVersion: number;
  result: string;
  retried: boolean;
  x: number;
  y: number;
};

export type Plan = Omit<PlanSpec, 'tasks'> & {
  id: number;
  /** The agent that proposed it and hears how it goes. Null when you wrote it. */
  agentId: string | null;
  /** `paused` is a running plan after Orvyn was closed: nothing new starts until you continue it. */
  state: 'proposed' | 'returned' | 'replaced' | 'running' | 'paused' | 'done' | 'canceled';
  tasks: PlanTask[];
  /** How many tokens its agents may use together before it pauses. */
  budget?: number | null;
  /** Why it is paused, if that is a budget. */
  held?: string;
  /** Agents whose task went to another one. What they used still counts. */
  former?: string[];
};

export const MAX_TASKS = 8;

/** Everything a task waits for, directly or not. */
export function before(tasks: TaskSpec[], id: string): Set<string> {
  const found = new Set<string>();
  const add = (x: string) => { for (const d of tasks.find((t) => t.id === x)?.dependsOn ?? []) if (!found.has(d)) { found.add(d); add(d); } };
  add(id);
  return found;
}

/** What is wrong with a plan, in words its author can act on. Empty when it can run. */
export function problems(plan: PlanSpec, roles: string[]): string[] {
  const { tasks } = plan, ids = tasks.map((t) => t.id), found: string[] = [];
  if (!plan.goal.trim()) found.push('The plan has no goal.');
  if (!tasks.length) found.push('The plan has no tasks.');
  if (tasks.length > MAX_TASKS) found.push(`The plan has ${tasks.length} tasks. The most is ${MAX_TASKS}.`);
  for (const [i, t] of tasks.entries()) {
    const name = t.id ? `Task "${t.id}"` : `Task ${i + 1}`;
    if (!/^[a-z0-9-]{1,40}$/.test(t.id)) found.push(`${name} needs an id of lowercase letters, digits and dashes.`);
    else if (ids.indexOf(t.id) !== i) found.push(`Two tasks have the id "${t.id}".`);
    if (!t.title.trim() || !t.instructions.trim()) found.push(`${name} needs a title and instructions.`);
    if (!t.acceptance.some((a) => a.trim())) found.push(`${name} does not say when it is done.`);
    if (!roles.includes(t.role)) found.push(`${name} uses the role "${t.role}", which does not exist. The roles are: ${roles.join(', ')}.`);
    for (const d of t.dependsOn) if (!ids.includes(d)) found.push(`${name} depends on "${d}", which is not in the plan.`);
  }
  const round = ids.filter((id) => before(tasks, id).has(id));
  if (round.length) found.push(`These tasks wait for each other, so none could start: ${round.join(', ')}.`);
  return found;
}

/** Two tasks, by id, whose files are the same or linked. The code of `b` relies on that of `a`, or neither relies on the other. */
export type Tie = { a: string; b: string; why: string };
/** What the code graph knows about the files of a plan's tasks. `unknown` lists tasks it cannot judge, with the files it does not have. `problem` says why it knows nothing. */
export type Ties = { ties: Tie[]; unknown: { id: string; files: string[] }[]; problem: string };

export const tidyPath = (p: string) => p.trim().replace(/^\.\//, '').replace(/\/$/, '');
const same = (a: string, b: string) => { const [x, y] = [a, b].map(tidyPath); return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`); };

/** Pairs of tasks that may run at the same time though their files are the same, or `linked` by the code graph. */
export function overlaps(tasks: TaskSpec[], linked: Tie[] = []): Tie[] {
  return tasks.flatMap((a, i) => tasks.slice(i + 1).flatMap((b): Tie[] => {
    if (before(tasks, a.id).has(b.id) || before(tasks, b.id).has(a.id)) return [];
    const files = a.files.filter((f) => f && b.files.some((g) => g && same(f, g)));
    if (files.length) return [{ a: a.id, b: b.id, why: `both name ${files.join(', ')}` }];
    return linked.filter((t) => (t.a === a.id && t.b === b.id) || (t.a === b.id && t.b === a.id));
  }));
}

/** Which tasks can start together: first those that wait for nothing, then those that wait only for them, and so on. */
export function steps(tasks: TaskSpec[]): TaskSpec[][] {
  const depth = (id: string): number => { const t = tasks.find((x) => x.id === id); return t ? Math.max(0, ...t.dependsOn.map((d) => depth(d) + 1)) : 0; };
  return [...Map.groupBy(tasks, (t) => depth(t.id))].sort(([x], [y]) => x - y).map(([, group]) => group);
}
