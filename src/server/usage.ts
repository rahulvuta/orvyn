import type { DatabaseSync } from 'node:sqlite';
import type { AgentUsage, Provider } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import type { Engine } from './engine.ts';
import type { Route } from './http.ts';

/** Token totals from what the providers reported, and their plan limits read at that moment. */
export function usageRoutes({ engine, db, adapters }: { engine: Engine; db: DatabaseSync; adapters: Record<Provider, Adapter> }): Route {
  const last = db.prepare("SELECT max(at) AS at FROM events WHERE agent = ? AND type = 'usage'");
  return async (method, [area, what, provider]) => {
    if (method !== 'GET' || area !== 'usage') return;
    if (!what) return engine.agents().map(({ id, name, provider, model, usage }): AgentUsage => ({ id, name, provider, model, usage, at: (last.get(id) as { at: number | null }).at }));
    if (what === 'limits' && (provider === 'claude' || provider === 'codex')) return adapters[provider].limits();
  };
}
