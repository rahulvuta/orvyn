import { execFile } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { delimiter, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ConnectStep, Guests as State } from '../shared/guests.ts';
import type { Provider } from '../shared/types.ts';
import { redact, UserError, type Engine } from './engine.ts';
import { readFolder, TEMPLATE } from './folder.ts';
import type { Route } from './http.ts';
import { serve, type Tool } from './mcp.ts';
import { writesInside } from './worktrees.ts';

/** All a session outside Orvyn may use. Each only reads what has landed. */
const READING = ['query_graph', 'get_impact', 'get_context'];
/** Not `orvyn`, which is what Orvyn's own agents call it: Codex refuses to start if the user's settings describe that one differently. */
const NAME = 'orvyn-graph';
const START = '<!-- orvyn -->', END = '<!-- /orvyn -->';
const POINTER = `${START}
## Code graph

Orvyn keeps a graph of this project's code. Before you search for callers or trace dependencies by hand, ask its tools: \`query_graph\` finds code and everything that uses it, \`get_impact\` lists what depends on it, and \`get_context\` picks what matters for a task. The graph describes the committed code, not your edits. If the tools are missing or fail, go on without them.
${END}
`;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const quote = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`);

type Run = (command: string, args: string[]) => Promise<string>;
const runProgram: Run = async (command, args) => (await promisify(execFile)(command, args, { timeout: 30_000 })).stdout;

/** Where `node` is found, since the real path of this one can change with every update. */
function nodePath() {
  const found = (process.env.PATH ?? '').split(delimiter).map((d) => join(d, 'node')).find((p) => { try { return realpathSync(p) === realpathSync(process.execPath); } catch { return false; } });
  return found ?? process.execPath;
}

/** Lets the user's own Claude Code and Codex sessions ask the graph of one project. They can read it and nothing else. */
export class Guests {
  private engine: Engine;
  private db: DatabaseSync;
  private home: string;
  private url: string;
  private tools: Record<string, Tool>;
  private run: Run;

  constructor(o: { engine: Engine; db: DatabaseSync; home: string; url: string; tools: Record<string, Tool>; run?: Run }) {
    this.engine = o.engine; this.db = o.db; this.home = o.home; this.url = o.url; this.run = o.run ?? runProgram;
    this.tools = Object.fromEntries(READING.map((t) => [t, o.tools[t]]));
    o.db.exec('CREATE TABLE IF NOT EXISTS guests (project TEXT PRIMARY KEY, token TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, used_at INTEGER)');
    // The address or the tools may have changed since the last start.
    for (const { project } of o.db.prepare('SELECT project FROM guests').all() as { project: string }[]) {
      try { this.write(project, JSON.parse(readFileSync(this.file(project), 'utf8')).token); } catch { this.db.prepare('DELETE FROM guests WHERE project = ?').run(project); }
    }
  }

  private file(project: string) { return join(this.home, 'guests', `${hash(project).slice(0, 16)}.json`); }

  /** Only the user can read it. It never goes into the project or into anyone's settings. */
  private write(project: string, token: string) {
    mkdirSync(join(this.home, 'guests'), { recursive: true, mode: 0o700 });
    const tools = Object.entries(this.tools).map(([name, t]) => ({ name, description: t.description, inputSchema: z.toJSONSchema(z.object(t.input)), annotations: { readOnlyHint: true } }));
    writeFileSync(this.file(project), JSON.stringify({ url: this.url, token, tools }), { mode: 0o600 });
  }

  private project() {
    const p = this.engine.project();
    if (!p) throw new UserError('Open a repository first.');
    return p.path;
  }

  // --- answering ---

  /** The project this token belongs to. */
  caller(authorization = '') {
    if (!authorization.startsWith('Bearer ')) return;
    const mine = Buffer.from(hash(authorization.slice(7)));
    return (this.db.prepare('SELECT project, token FROM guests').all() as { project: string; token: string }[]).find((g) => timingSafeEqual(Buffer.from(g.token), mine))?.project;
  }

  handle(project: string, req: IncomingMessage, res: ServerResponse, body: unknown) {
    return serve(this.tools, async (t, args) => {
      const open = () => { if (this.engine.project()?.path !== project) throw new UserError('Orvyn has another repository open, so it cannot answer about this one. Go on without it.'); };
      open();
      // These tools ask nothing about who calls. If one ever does, it must not get an agent here.
      const answer = await t.run(undefined as never, args);
      open(); // it may have changed meanwhile, and then this is about the other one
      this.db.prepare('UPDATE guests SET calls = calls + 1, used_at = ? WHERE project = ?').run(Date.now(), project);
      return answer;
    }, req, res, body);
  }

  // --- connecting ---

  private command() { return [nodePath(), join(import.meta.dirname, 'bridge.ts'), this.home]; }

  private async steps(): Promise<ConnectStep[]> {
    const repo = this.project();
    const text = (f: string) => { try { return readFileSync(join(repo, f), 'utf8'); } catch { return ''; } };
    const missing = Object.keys(TEMPLATE).filter((f) => !existsSync(join(repo, f)));
    const pointer = (id: 'claude-md' | 'agents-md', file: string, reader: string): ConnectStep => ({
      id, title: `Tell ${reader} about it`, where: `${existsSync(join(repo, file)) ? 'Added at the end of' : 'New file'} ${file}`, text: POINTER, done: text(file).includes(START),
      problem: writesInside(repo, file) ? '' : `${file} leads out of the project, so Orvyn does not write to it.`,
    });
    const claude = pointer('claude-md', 'CLAUDE.md', 'Claude Code');
    const same = existsSync(join(repo, 'CLAUDE.md')) && existsSync(join(repo, 'AGENTS.md')) && realpathSync(join(repo, 'CLAUDE.md')) === realpathSync(join(repo, 'AGENTS.md'));
    const agents = pointer('agents-md', 'AGENTS.md', 'Codex');
    return [
      { id: 'folder', title: 'Make a folder for your settings, notes and link corrections', where: `New files in ${repo}`, text: missing.map((f) => `${f}\n${TEMPLATE[f]}`).join('\n'), done: !missing.length, problem: missing.every((f) => writesInside(repo, f)) ? '' : '.orvyn leads out of the project, so Orvyn does not write to it.' },
      // One of the two may already lead to the other.
      ...same || /^@(\.\/)?AGENTS\.md\s*$/m.test(text('CLAUDE.md')) ? [] : [claude], agents,
      ...await Promise.all([this.server('claude', 'Claude Code', ['mcp', 'add', '--scope', 'user', NAME, '--']), this.server('codex', 'Codex', ['mcp', 'add', NAME, '--'])]),
    ];
  }

  private async server(id: Provider, name: string, add: string[]): Promise<ConnectStep> {
    const command = this.command();
    const step = { id, title: `Add Orvyn's tools to ${name}`, where: `Runs this command, which changes your own ${name} settings for all projects. In a project you did not connect, it offers no tools.`, text: [id, ...add, ...command].map(quote).join(' ') };
    const now = await this.run(id, ['mcp', 'get', NAME]).catch((e: NodeJS.ErrnoException & { stderr?: string }) => {
      if (e.code === 'ENOENT') return null;
      return /no mcp server/i.test(`${e.stderr ?? ''} ${e.message}`) ? '' : new Error(redact(e.stderr || e.message).slice(0, 300));
    });
    if (now === null) return { ...step, done: false, problem: `${name} is not installed.` };
    if (now instanceof Error) return { ...step, done: false, problem: `${name} did not say which tool servers it has: ${now.message}` };
    const done = command.slice(1).every((w) => now.includes(w));
    return { ...step, done, problem: now && !done ? `${name} already has a tool server named ${NAME} that starts something else. To replace it, run \`${id} mcp remove ${NAME}\` and look again.` : '' };
  }

  private async state(): Promise<State> {
    const repo = this.project(), steps = await this.steps();
    const row = this.db.prepare('SELECT calls, used_at FROM guests WHERE project = ?').get(repo) as { calls: number; used_at: number | null } | undefined;
    return { connected: !!row, calls: row?.calls ?? 0, usedAt: row?.used_at ?? null, steps, seen: hash(JSON.stringify([repo, steps])), problems: readFolder(repo).problems };
  }

  /** Does the steps the user ticked, and only if they are still what the user saw. */
  private async connect(chosen: unknown, seen: unknown) {
    const repo = this.project(), now = await this.state();
    if (seen !== now.seen || repo !== this.project()) throw new UserError('Something changed since you looked. Check the steps again.');
    const steps = now.steps.filter((s) => Array.isArray(chosen) && chosen.includes(s.id) && !s.done);
    const stuck = steps.find((s) => s.problem);
    if (stuck) throw new UserError(stuck.problem);
    if (!now.connected) {
      const token = randomBytes(32).toString('hex');
      this.write(repo, token);
      this.db.prepare('INSERT INTO guests (project, token) VALUES (?, ?)').run(repo, hash(token));
    }
    for (const s of steps) {
      if (s.id === 'folder') for (const [f, body] of Object.entries(TEMPLATE)) { if (!existsSync(join(repo, f))) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body, { flag: 'wx' }); } }
      else if (s.id === 'claude-md' || s.id === 'agents-md') {
        const file = join(repo, s.id === 'claude-md' ? 'CLAUDE.md' : 'AGENTS.md');
        const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
        writeFileSync(file, `${old && `${old.trimEnd()}\n\n`}${POINTER}`);
      } else await this.run(s.id, [...s.id === 'claude' ? ['mcp', 'add', '--scope', 'user', NAME, '--'] : ['mcp', 'add', NAME, '--'], ...this.command()]).catch((e) => { throw new UserError(`${s.title} failed: ${redact(e.stderr || e.message).slice(0, 500)}`); });
    }
    return this.state();
  }

  /** The token stops working at once. What was written into files and settings stays, since the user may have edited it. */
  private disconnect() {
    const repo = this.project();
    this.db.prepare('DELETE FROM guests WHERE project = ?').run(repo);
    rmSync(this.file(repo), { force: true });
    return this.state();
  }

  routes: Route = async (method, [area, action], b) => {
    if (area !== 'guests') return;
    if (method === 'GET' && !action) return this.state();
    if (method !== 'POST') return;
    if (action === 'connect') return this.connect(b.steps, b.seen);
    if (action === 'disconnect') return this.disconnect();
  };
}
