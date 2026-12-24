import type { DatabaseSync } from 'node:sqlite';
import type { Provider } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import { assumptionTools } from './assumptions.ts';
import { Auto } from './auto.ts';
import { Duties } from './duties.ts';
import type { Engine } from './engine.ts';
import type { Graph } from './graph.ts';
import type { Route } from './http.ts';
import { Mcp, type Tool } from './mcp.ts';
import { Messages } from './messages.ts';
import { Outside } from './outside.ts';
import { Plans } from './plans.ts';
import { Reviews } from './reviews.ts';
import { Roles } from './roles.ts';

export type Team = ReturnType<typeof createTeam>;

/** Connects roles, tools, messages and reviews to the engine. Give a feature's own tools in `tools`. */
export function createTeam(o: { engine: Engine; db: DatabaseSync; adapters: Record<Provider, Adapter>; url: string; graph?: Graph; tools?: Record<string, Tool>; patience?: number }) {
  const { engine, db, adapters } = o;
  const tools: Record<string, Tool> = {};
  const known = { all: [] as string[], writing: [] as string[] };
  const outside = new Outside(db);
  const roles = new Roles(db, known, () => outside.list().map((s) => s.id));
  const messages = new Messages(engine, o.patience);
  const auto = new Auto({ db, adapters });
  const reviews = new Reviews({ engine, db, roles, adapters, auto });
  const mcp = new Mcp({ engine, roles, tools, url: o.url, outside: () => outside.list() });
  const duties = new Duties({ engine, allowed: (a) => mcp.allowed(a), owed: (a) => reviews.owed(a), waitingFor: (id) => plans.waiting(id) ?? messages.waitingFor(id), tasked: (id) => plans.tasked(id), delegated: (id) => plans.delegated(id) });
  // After the duties, which decide first whether an agent that stopped is really done.
  const plans = new Plans({ engine, db, roles, adapters, auto, graph: o.graph, reviewersOf: (id) => reviews.reviewersOf(id) });
  Object.assign(tools, messages.tools, duties.tools, reviews.tools, plans.tools, assumptionTools(engine), o.tools);
  known.all = Object.keys(tools);
  known.writing = known.all.filter((t) => tools[t].writes);
  engine.allows = (a, name) => mcp.allowed(a).includes(name);
  engine.brief = (a) => mcp.allowed(a).includes('send_message') ? messages.brief(a) : '';

  const roleRoutes: Route = async (method, [area, id], body) => {
    if (area === 'tools' && method === 'GET') return known.all.map((name) => ({ name, description: tools[name].description, writes: !!tools[name].writes }));
    if (area === 'roles' && method === 'POST') return roles.save(body, id);
  };
  return { roles, mcp, reviews, auto, routes: [roleRoutes, outside.routes, reviews.routes, auto.routes, plans.routes] };
}
