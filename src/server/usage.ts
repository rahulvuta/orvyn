import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentPack } from '../shared/graph.ts';
import type { Evidence } from '../shared/savings.ts';
import type { AgentUsage, Limits, Provider } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import type { Engine } from './engine.ts';
import type { Route } from './http.ts';

/** Counts what the agents of the open project were given and what they did with it. The arithmetic is in savings.ts. */
function evidence(engine: Engine, db: DatabaseSync): Evidence {
  const agents = engine.agents();
  const pack = db.prepare('SELECT data FROM context_packs WHERE agent = ?');
  const used = db.prepare("SELECT data ->> 'summary' AS summary FROM events WHERE agent = ? AND type = 'tool' AND data ->> 'state' = 'started'");
  const stopped = db.prepare("SELECT count(DISTINCT data ->> 'id') AS n FROM events WHERE agent = ? AND type = 'change' AND data ->> 'state' = 'blocked'");
  // It starts with the whole history of another session, which no benchmark run did.
  const forked = db.prepare('SELECT 1 FROM agents WHERE id = ? AND fork_source IS NOT NULL');
  const found: Evidence = { agents: agents.length, given: 0, packTokens: 0, finished: [], files: 0, unopened: 0, graphCalls: 0, blocked: 0, readers: 0 };
  for (const a of agents) {
    const tools = (used.all(a.id) as { summary: string }[]).map((t) => t.summary);
    found.graphCalls += tools.filter((t) => /^orvyn: (query_graph|get_impact|get_context|check_change)$/.test(t)).length;
    found.blocked += (stopped.get(a.id) as { n: number }).n;
    if (a.access === 'read') found.readers += a.usage?.input ?? 0;
    const row = pack.get(a.id) as { data: string } | undefined;
    const given = row && (JSON.parse(row.data) as AgentPack).pack;
    if (!given) continue;
    found.given++;
    found.packTokens += given.tokens;
    if (a.status !== 'completed') continue;
    // A piece without a line break is only a title, so the agent saw no code of that file.
    const files = new Set(given.items.filter((i) => i.kind !== 'note' && i.kind !== 'rule' && i.text.includes('\n')).map((i) => i.file));
    found.files += files.size;
    // shortcut: a tool call that names a file of the same name counts as opening it, and `cat src/*` does not. Compare full paths if providers ever report the files they read.
    found.unopened += [...files].filter((f) => !tools.some((t) => t.includes(basename(f)))).length;
    if (a.access === 'write' && a.usage && !forked.get(a.id)) found.finished.push({ input: a.usage.input, cached: a.usage.cached });
  }
  return found;
}

const reads = new WeakMap<Adapter, { at: number; limits: Promise<Limits> }>();
/** The plan limits. Takes the last answer if it is less than `fresh` milliseconds old, also one that is still on its way. */
export function readLimits(adapter: Adapter, fresh = 0): Promise<Limits> {
  const last = reads.get(adapter);
  if (last && Date.now() - last.at < fresh) return last.limits;
  const read = { at: Date.now(), limits: adapter.limits() };
  reads.set(adapter, read);
  const forget = () => { if (reads.get(adapter) === read) reads.delete(adapter); };
  read.limits.then((r) => { if (r.problem) forget(); }, forget);
  return read.limits;
}

/** Token totals from what the providers reported, and their plan limits read at that moment. */
export function usageRoutes({ engine, db, adapters }: { engine: Engine; db: DatabaseSync; adapters: Record<Provider, Adapter> }): Route {
  const last = db.prepare("SELECT max(at) AS at FROM events WHERE agent = ? AND type = 'usage'");
  return async (method, [area, what, provider]) => {
    if (method !== 'GET' || area !== 'usage') return;
    if (!what) return engine.agents().map(({ id, name, provider, model, usage }): AgentUsage => ({ id, name, provider, model, usage, at: (last.get(id) as { at: number | null }).at }));
    if (what === 'savings') return evidence(engine, db);
    if (what === 'limits' && (provider === 'claude' || provider === 'codex')) return readLimits(adapters[provider]);
  };
}
