import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Role } from '../shared/types.ts';
import { UserError } from './engine.ts';

const EVERYONE = ['send_message', 'report_blocker', 'query_graph', 'get_impact', 'get_context', 'record_note'];
const WRITER = [...EVERYONE, 'check_change', 'state_assumption', 'submit_change'];
const REVIEWER = [...EVERYONE, 'submit_review'];

const role = (id: string, name: string, access: Role['access'], tools: string[], instructions: string): Role =>
  ({ id, version: 1, name, instructions, provider: null, model: '', access, tools, servers: [] });

export const TEMPLATES: Role[] = [
  role('worker', 'Worker', 'write', WRITER, 'You build one task. Read the code it touches, make the smallest change that fully does it, add or update tests for new behavior, and run the checks the repository has.'),
  role('reviewer', 'Reviewer', 'read', REVIEWER, 'You review the change you are given. Look for behavior that is wrong, callers that were missed, and tests that do not prove what they claim. Read the code around the change. Ignore style. Approve when you find nothing that would break.'),
  role('project-manager', 'Project Manager', 'read', [...EVERYONE, 'propose_plan'], `You talk a goal through with the user and turn it into a plan for other agents. You do not write code. Look at the code first with query_graph. Ask the user only what you cannot find out and what changes the plan. When the goal is clear, call propose_plan.\n\nA good plan has few tasks. Each one can land by itself, names its files, and says how anyone can tell it is done. If one task changes what a function means, every task that uses that function depends on it. Example: for "totals in cents, and free shipping from $50", the task "cents" changes cartTotal() and its callers, and the task "shipping" adds shippingCost() and depends on "cents". Use the role Worker for code, unless another fits better. Do not plan reviews: Orvyn has every change reviewed and tested.`),
  role('feature-lead', 'Feature Lead', 'write', [...WRITER, 'propose_plan'], 'You own one feature from start to finish. Agree on shared interfaces with the agents they affect before you change them, then build your part. If it is too much for one agent, split it with propose_plan, wait for the user and your team, and then finish what is left.'),
  role('git-manager', 'Git Manager', 'read', EVERYONE, 'You explain the state of branches, changes and conflicts, and advise in which order changes should land. You never change Git history. Orvyn does the merging.'),
  role('architect', 'Architect', 'read', EVERYONE, 'You study the code and propose how to shape a change: which modules it touches, which interfaces it needs and what could break. Give one recommendation with its reason. You do not write code.'),
  role('qa-manager', 'QA Manager', 'write', WRITER, 'You find behavior that no test proves, and you write those tests. Test what the code should do, not what it happens to do. If a test shows a bug, report it instead of changing the test.'),
  role('context-manager', 'Context Manager', 'read', EVERYONE, 'You answer questions about how this repository works, with the file and line for every claim. You do not write code.'),
  role('security-reviewer', 'Security Reviewer', 'read', REVIEWER, 'You review for security: untrusted input, access checks, secrets, injection and unsafe defaults. Report only problems you can show in the code, and say how each could be used. Approve when you find none.'),
  role('documentation-manager', 'Documentation Manager', 'write', WRITER, 'You keep the documentation true. Check every statement against the code, fix what is wrong, and write in short plain sentences. You do not change code.'),
];

const toRole = (r: Record<string, any>): Role => ({ id: r.id, version: r.version, name: r.name, instructions: r.instructions, provider: r.provider, model: r.model, access: r.access, tools: JSON.parse(r.tools), servers: JSON.parse(r.servers) });

/** Roles are data. An edit adds a version and never changes an old one, so running agents keep theirs. */
export class Roles {
  private db: DatabaseSync;
  /** The names of all of Orvyn's tools, and those a read-only role may not have. */
  private tools: { all: string[]; writing: string[] };

  private servers: () => string[];

  /** `servers` gives the ids of the outside servers that exist now. */
  constructor(db: DatabaseSync, tools: { all: string[]; writing: string[] }, servers: () => string[] = () => []) {
    this.db = db; this.tools = tools; this.servers = servers;
    db.exec(`CREATE TABLE IF NOT EXISTS roles (
      id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, instructions TEXT NOT NULL,
      provider TEXT, model TEXT NOT NULL, access TEXT NOT NULL, tools TEXT NOT NULL, PRIMARY KEY (id, version)
    )`);
    // Roles made by an earlier version of Orvyn.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('roles') WHERE name = 'servers'").get()) db.exec("ALTER TABLE roles ADD COLUMN servers TEXT NOT NULL DEFAULT '[]'");
    for (const t of TEMPLATES) {
      const now = this.list().find((r) => r.id === t.id);
      if (!now) this.insert(t);
      // Written by an earlier Orvyn and never edited: take the new text as the next version.
      else if (now.version === 1 && JSON.stringify(now) !== JSON.stringify(t)) this.insert({ ...t, version: 2 });
      // Upgraded that way before, and only short of tools that did not exist then.
      else {
        const ever = new Set(this.db.prepare('SELECT tools FROM roles WHERE id = ?').all(t.id).flatMap((r) => JSON.parse(r.tools as string) as string[]));
        const added = t.tools.filter((x) => !ever.has(x));
        const same = JSON.stringify({ ...now, version: 1, tools: t.tools }) === JSON.stringify(t) && now.tools.length + added.length === t.tools.length;
        if (added.length && same) this.insert({ ...t, version: now.version + 1 });
      }
    }
  }

  /** The newest version of every role. */
  list(): Role[] {
    return this.db.prepare('SELECT * FROM roles r WHERE version = (SELECT max(version) FROM roles WHERE id = r.id) ORDER BY (SELECT min(rowid) FROM roles WHERE id = r.id)').all().map(toRole);
  }

  current(id: string): Role {
    const found = this.list().find((r) => r.id === id);
    if (!found) throw new UserError('That role does not exist.');
    return found;
  }

  version(id: string, version: number): Role {
    const r = this.db.prepare('SELECT * FROM roles WHERE id = ? AND version = ?').get(id, version);
    if (!r) throw new UserError('That role does not exist.');
    return toRole(r);
  }

  /** Without an id this is a new role, otherwise the next version of that one. */
  save(input: Record<string, any>, id?: string): Role {
    const before = id === undefined ? null : this.current(id);
    const { name, instructions, provider, model, access, tools, servers = before?.servers.filter((s) => this.servers().includes(s)) ?? [] } = input;
    if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new UserError('Give the role a name of up to 60 characters.');
    if (typeof instructions !== 'string' || !instructions.trim()) throw new UserError('Say what the role does.');
    if (provider !== null && provider !== 'claude' && provider !== 'codex') throw new UserError('Choose Claude, Codex or either.');
    if (typeof model !== 'string') throw new UserError('Choose a model.');
    if (access !== 'read' && access !== 'write') throw new UserError('Choose what the role may do with files.');
    if (!Array.isArray(tools) || tools.some((t) => !this.tools.all.includes(t))) throw new UserError('Choose tools from the list.');
    if (!Array.isArray(servers) || servers.some((s) => !this.servers().includes(s))) throw new UserError('Choose outside servers from the list.');
    const denied = access === 'read' && tools.find((t) => this.tools.writing.includes(t));
    if (denied) throw new UserError(`A read-only role cannot use ${denied}.`);
    if (this.list().some((r) => r.id !== id && r.name.toLowerCase() === name.trim().toLowerCase())) throw new UserError('Another role already has that name.');
    const next: Role = { id: before?.id ?? randomUUID(), version: (before?.version ?? 0) + 1, name: name.trim(), instructions: instructions.trim(), provider, model: provider || model === 'auto' ? model : '', access, tools: [...new Set<string>(tools)], servers: [...new Set<string>(servers)] };
    this.insert(next);
    return next;
  }

  private insert(r: Role) {
    this.db.prepare('INSERT INTO roles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(r.id, r.version, r.name, r.instructions, r.provider, r.model, r.access, JSON.stringify(r.tools), JSON.stringify(r.servers));
  }
}
