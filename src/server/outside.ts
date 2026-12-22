import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ListedServer, OutsideServer, OutsideTool } from '../shared/outside.ts';
import type { OpenOptions } from './adapters/adapter.ts';
import { redact, UserError } from './engine.ts';
import type { Route } from './http.ts';

/** Ours, and those Claude Code keeps for its own servers. */
const TAKEN = ['orvyn', 'orvyn-graph', 'ide', 'workspace', 'computer-use', 'claude-in-chrome', 'claude-preview', 'claude-browser'];
const SECRET = /(key|token|secret|password)=./i;
const LOCAL = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * How a command is started, for both providers and for the test. From the home folder, because in a worktree a file an
 * agent wrote could run in its place, and without the token that lets an agent call Orvyn.
 */
export const launch = (s: OutsideServer) => ({ command: '/bin/sh', args: ['-c', 'cd && unset ORVYN_AGENT_TOKEN && exec "$@"', 'orvyn', s.command, ...s.args] });

const keyMissing = (s: OutsideServer) => !!s.key && !process.env[s.key];

/** The granted servers that can start. The user is told about the others, and the agent works without them. */
export function usable(o: OpenOptions): OutsideServer[] {
  return (o.outside ?? []).filter((s) => {
    if (keyMissing(s)) o.onEvent({ type: 'notice', text: `Working without the tool server ${s.name}: ${s.key} is not set. Set it in your terminal and start Orvyn again.` });
    return !keyMissing(s);
  });
}

/** Starts or contacts the server once, as an agent's session would, and asks for its tools. */
export async function probe(s: OutsideServer, patience = 60_000): Promise<OutsideTool[]> {
  if (keyMissing(s)) throw new UserError(`${s.key} is not set. Set it in your terminal and start Orvyn again.`);
  const key = s.key && process.env[s.key]!;
  const client = new Client({ name: 'orvyn', version: '0.0.0' });
  let said = '';
  let transport;
  if (s.command) {
    transport = new StdioClientTransport({ ...launch(s), env: { ...getDefaultEnvironment(), ...(key && { [s.key]: key }) }, stderr: 'pipe' });
    transport.stderr!.on('data', (d) => { said = (said + d).slice(-2000); });
  } else transport = new StreamableHTTPClientTransport(new URL(s.url), { requestInit: key ? { headers: { Authorization: `Bearer ${key}` } } : {} });
  try {
    await client.connect(transport, { timeout: patience });
    const { tools } = await client.listTools(undefined, { timeout: patience }); // shortcut: first page only, follow nextCursor if a server has more
    return tools.map((t) => ({ name: t.name, description: t.description ?? '' }));
  } catch (e) {
    const { message, cause } = e as Error & { cause?: Error };
    const why = [message, cause?.message, said.trim()].filter(Boolean).join('\n').slice(0, 1500);
    throw new UserError(`${s.name} did not ${s.command ? 'start' : 'answer'}. ${redact(key ? why.replaceAll(key, '[hidden key]') : why)}`);
  } finally { await client.close(); }
}

/** The outside servers the user added. One is never changed, only removed, so what was reviewed is what runs. */
export class Outside {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS outside_servers (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, command TEXT NOT NULL, args TEXT NOT NULL, url TEXT NOT NULL, key TEXT NOT NULL)');
  }

  list(): OutsideServer[] {
    return this.db.prepare('SELECT * FROM outside_servers ORDER BY name').all().map((r) => ({ ...r, args: JSON.parse(r.args as string) }) as OutsideServer);
  }

  /** What would be saved, or a reason why not. */
  read(input: Record<string, any>): Omit<OutsideServer, 'id'> {
    const { name, command = '', args = [], url = '', key = '' } = input;
    if ([name, command, url, key].some((v) => typeof v !== 'string') || !Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new UserError('Name, command, URL and key must be text.');
    const s = { name: name.trim(), command: command.trim(), args: args as string[], url: url.trim(), key: key.trim() };
    if (!/^[a-z][a-z0-9-]{0,29}$/.test(s.name)) throw new UserError('Give it a short name of lowercase letters, numbers and dashes.');
    if (TAKEN.includes(s.name)) throw new UserError(`The name ${s.name} is reserved. Choose another.`);
    if (this.list().some((x) => x.name === s.name)) throw new UserError('Another server already has that name.');
    if (!s.command === !s.url) throw new UserError('Give either a command or a URL.');
    if (s.url) {
      const u = URL.parse(s.url);
      if (!u || !['http:', 'https:'].includes(u.protocol)) throw new UserError('That is not a web address.');
      if (u.protocol === 'http:' && !LOCAL.includes(u.hostname)) throw new UserError('Use https for a server that is not on this machine.');
      if (u.username || u.password) throw new UserError('Do not put a password in the URL. Name an environment variable instead.');
      s.args = [];
    }
    const words = [s.command, ...s.args, s.url];
    if (words.some((w) => redact(w) !== w || SECRET.test(w))) throw new UserError('That looks like it holds a key, which Orvyn would have to store. Put the key in an environment variable and give its name.');
    if (words.some((w) => w.includes('${') || w.includes('\0'))) throw new UserError('Orvyn does not fill in ${...}. Write the value itself, or name a key.'); // Claude Code would, Codex would not
    if (s.key && (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.key) || s.key.startsWith('ORVYN_'))) throw new UserError('Give the name of an environment variable, such as DOCS_API_KEY, not the key itself.');
    return s;
  }

  add(input: Record<string, any>): OutsideServer {
    const s = { id: randomUUID(), ...this.read(input) };
    this.db.prepare('INSERT INTO outside_servers VALUES (?, ?, ?, ?, ?, ?)').run(s.id, s.name, s.command, JSON.stringify(s.args), s.url, s.key);
    return s;
  }

  routes: Route = async (method, [area, id, action], body) => {
    if (area !== 'servers') return;
    const shown = (s: OutsideServer): ListedServer => ({ ...s, keyMissing: keyMissing(s) });
    if (method === 'GET' && !id) return this.list().map(shown);
    if (method !== 'POST') return;
    if (!id) return shown(this.add(body));
    if (id === 'review') return shown({ id: '', ...this.read(body) });
    const s = this.list().find((x) => x.id === id);
    if (!s) throw new UserError('That server does not exist.');
    if (action === 'test') return probe(s);
    if (action === 'remove') return this.db.prepare('DELETE FROM outside_servers WHERE id = ?').run(id), {};
  };
}
