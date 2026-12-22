import type { DatabaseSync } from 'node:sqlite';
import type { Provider } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import { Duties } from './duties.ts';
import type { Engine } from './engine.ts';
import type { Route } from './http.ts';
import { Mcp, type Tool } from './mcp.ts';
import { Messages } from './messages.ts';
import { Reviews } from './reviews.ts';
import { Roles } from './roles.ts';

export type Team = ReturnType<typeof createTeam>;

/** Connects roles, tools, messages and reviews to the engine. Give a feature's own tools in `tools`. */
export function createTeam(o: { engine: Engine; db: DatabaseSync; adapters: Record<Provider, Adapter>; url: string; tools?: Record<string, Tool>; patience?: number }) {
  const { engine, db, adapters } = o;
  const tools: Record<string, Tool> = {};
  const known = { all: [] as string[], writing: [] as string[] };
  const roles = new Roles(db, known);
  const messages = new Messages(engine, o.patience);
  const reviews = new Reviews({ engine, db, roles, adapters });
  const mcp = new Mcp({ engine, roles, tools, url: o.url });
  const duties = new Duties({ engine, allowed: (a) => mcp.allowed(a), owed: (a) => reviews.owed(a), waitingFor: (id) => messages.waitingFor(id) });
  Object.assign(tools, messages.tools, duties.tools, reviews.tools, o.tools);
  known.all = Object.keys(tools);
  known.writing = known.all.filter((t) => tools[t].writes);
  engine.brief = (a) => mcp.allowed(a).includes('send_message') ? messages.brief(a) : '';

  const roleRoutes: Route = async (method, [area, id], body) => {
    if (area === 'tools' && method === 'GET') return known.all.map((name) => ({ name, description: tools[name].description, writes: !!tools[name].writes }));
    if (area === 'roles' && method === 'POST') return roles.save(body, id);
  };
  return { roles, mcp, reviews, routes: [roleRoutes, reviews.routes] };
}
