import { ts } from 'ts-morph';
import type { GraphEdge, GraphNode, Wire } from '../shared/graph.ts';
import { handedOut, nameOf, strip } from './extract.ts';

// Some code depends on other code only through a shared name: a request and its route, an event and its listeners. The
// compiler cannot see that. Each file gives up its ends, and `join` pairs them over all files. A missed link is better than an invented one.

/** Packages whose apps and routers take `.get('/x', handler)`. */
const WEB = /^(express|express-promise-router|fastify|hono|@hono\/.+|koa|koa-router|@koa\/router|polka|restify|find-my-way|itty-router|elysia)$/;
const ROUTER = /(app|application|router|routes|server|express|fastify(instance)?|hono|koa)$/i;
const CLIENTS = new Set(['axios', 'ky', 'ofetch', 'got', 'superagent', 'node-fetch', 'cross-fetch', 'undici']);
/** What makes an emitter that only this process can hear. */
const EMITTERS = new Set(['events', 'node:events', 'eventemitter3', 'mitt', 'nanoevents', 'tiny-emitter']);
/** Names the platform itself sends. Two ends that share one have usually nothing to do with each other. */
const COMMON = /^(abort|beforeunload|blur|cancel|change|clear|click|close|connect|connection|contextmenu|copy|cut|data|dblclick|disconnect|drag\w*|drain|drop|end|error|exit|finish|focus\w*|hashchange|input|invalid|key\w+|line|listening|load|loaded|message|messageerror|mouse\w+|offline|online|open|paste|pause|pipe|play|pointer\w+|popstate|readable|ready|request|reset|resize|response|resume|scroll|select|storage|submit|timeout|toggle|touch\w+|transitionend|animationend|uncaughtException|unhandledRejection|unload|unpipe|upgrade|visibilitychange|wheel|SIG[A-Z]+)$/;
const TEST = /(^|\/)(tests?|__tests__|__mocks__|mocks|spec|e2e)\/|[._-](test|spec)\.\w+$|(^|\/)(test_[^/]*|conftest)\.py$/;
/** More handlers than this for one request, or more pairs than this for one event, and the name says nothing. */
const MAX_HANDLERS = 20, MAX_PAIRS = 400;

// The unknown pieces of an address: one value, what comes before the path, and something that may hold slashes.
const VALUE = '\0', HOST = '\x01', PATH = '\x02';
const KNOWN = /[^\0\x01\x02]/;

const fileOf = (id: string) => id.split('#')[0];

/** `GET /users/:param`, the same for every way to write it. Null if it cannot be told. */
export function routeName(method: string, address: string): string | null {
  const path = address.replace(/^(\w+:)?\/\/[^/?#]*|^\x01/, '').replace(/(\/:\w+)\?(?=\/|$)/g, '$1').replace(/[?#][^]*$/, '');
  if (!path.startsWith('/') || /[\x01\x02*]|\.\.\./.test(path)) return null;
  const parts = path.split('/').filter(Boolean).map((p) => (/^([:{[<]|\0)/.test(p) ? ':param' : p));
  return parts.some((p) => p.includes(VALUE)) ? null : `${method} /${parts.join('/')}`;
}

/** Pairs the ends found in all files. */
export function join(wires: Wire[]): GraphEdge[] {
  const edges = new Map<string, GraphEdge>();
  const add = (kind: 'requests' | 'listens', from: Wire, to: Wire) => {
    const file = fileOf(from.from), toFile = fileOf(to.from), key = JSON.stringify([from.from, to.from, kind]);
    // What a test sets up, only that test uses.
    if (from.from === to.from || edges.has(key) || (file !== toFile && TEST.test(toFile))) return;
    edges.set(key, { from: from.from, to: to.from, toFile, kind, text: from.name, file, line: from.line });
  };
  const of = (role: Wire['role']) => wires.filter((w) => w.role === role);

  const split = (name: string) => { const at = name.indexOf(' '); return { method: name.slice(0, at), path: name.slice(at + 1).split('/') }; };
  // A route is also found without the prefix it is mounted under. The most mounted one is the real one.
  const mounts = new Map<string, number>();
  for (const { on } of of('route')) if (on) mounts.set(on[0], Math.max(on.length, mounts.get(on[0]) ?? 0));
  const routes = Map.groupBy(of('route').filter((w) => !w.on || w.on.length === mounts.get(w.on[0])).map((wire) => ({ wire, ...split(wire.name) })), (r) => r.path.length);
  const answers = new Map<string, Wire[]>();
  const answer = (name: string) => {
    const { method, path } = split(name);
    const fit = (routes.get(path.length) ?? []).filter((r) => (method === 'ANY' || r.method === 'ANY' || r.method === method) && path.every((p, i) => p === r.path[i] || r.path[i] === ':param'));
    // `/users/me` goes to the route of that name before `/users/:param`, and a named method comes before any method.
    const rank = (r: typeof fit[number]) => r.path.map((p) => (p === ':param' ? 0 : 1)).join('') + (method === 'ANY' || r.method === method ? 1 : 0);
    const best = fit.map(rank).sort().at(-1);
    const found = fit.filter((r) => rank(r) === best).map((r) => r.wire);
    return found.length > MAX_HANDLERS ? [] : found;
  };
  for (const w of of('request')) {
    if (!answers.has(w.name)) answers.set(w.name, answer(w.name));
    for (const r of answers.get(w.name)!) add('requests', w, r);
  }

  const emits = Map.groupBy(of('emit'), (w) => w.name);
  for (const [name, listens] of Map.groupBy(of('listen'), (w) => w.name)) {
    const sent = emits.get(name) ?? [];
    if (sent.length * listens.length <= MAX_PAIRS) for (const l of listens) for (const e of sent) if (together(name, l.on ?? [], e.on ?? [])) add('listens', l, e);
  }
  return [...edges.values()];
}

/** If two receivers can be the same thing. A `?` marks one that is only known by where it was declared. */
function together(name: string, a: string[], b: string[]) {
  if (a.length && b.length && (b.includes(a[0]) || a.includes(b[0]))) return a[0] !== 'dom' || b[0] !== 'dom' || !COMMON.test(name);
  const known = (x: string[]) => x.length > 0 && !x[0].startsWith('?');
  return !COMMON.test(name) && !(known(a) && known(b));
}

type Compiler = {
  checker: ts.TypeChecker;
  /** Null for a file that is not part of the graph. */
  declare(sf: ts.SourceFile): { owner: Map<ts.Node, string> } | null;
  symbolAt(n: ts.Node): ts.Symbol | undefined;
  targets(name: ts.Node): GraphNode[];
};
type Spot = { id: string; line: number };
/** What a wrapper's parameters are given at one call. */
type Given = Map<ts.Symbol, ts.Expression>;
type Sent = { base: string; url: ts.Expression; verb: string; options?: ts.Expression };
/** `inline` holds the functions written in the call itself. */
type Route = { router: ts.Symbol | undefined; at: string; call: ts.CallExpression; by: ts.Node; inline: ts.FunctionLikeDeclaration[]; method: string; path: string };
type Mount = { onto: ts.Symbol | undefined; at: string; path: string; router: ts.Symbol };

const isFunction = (n: ts.Node | undefined): n is ts.FunctionLikeDeclaration => !!n && ts.isFunctionLike(n) && 'body' in n && !!n.body;
const isAny = (t: ts.Type) => (t.flags & ts.TypeFlags.Any) !== 0;
const each = (n: ts.Node, see: (n: ts.Node) => void) => ts.forEachChild(n, (c) => { see(c); each(c, see); });
const nobody: Given = new Map();

/** A route whose handler is written in place. `start` is where its own part of a chain of calls begins. */
export type InlineRoute = { call: ts.CallExpression; start: ts.Node; name: string; body: ts.Node };
type Wiring = {
  wiresIn(path: string, sf: ts.SourceFile): Wire[];
  /** Asks only the syntax and the checker, never `declare`, which needs this answer. */
  inlineRoutes(sf: ts.SourceFile): InlineRoute[];
};

/** Finds the ends in one file at a time. What it says about a file depends only on that file and what it imports. */
export function wiring({ checker, declare, symbolAt, targets }: Compiler): Wiring {
  const pathOf = (n: ts.Node) => n.getSourceFile().fileName.slice(1);
  const key = (n: ts.Node) => `${pathOf(n)}:${n.pos}`;
  const lineAt = (n: ts.Node) => { const sf = n.getSourceFile(); return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1; };
  const around = (n: ts.Node): Spot => {
    const owner = declare(n.getSourceFile())?.owner;
    let at: ts.Node | undefined = n;
    while (at && !owner?.has(at)) at = at.parent;
    return { id: (at && owner?.get(at)) ?? pathOf(n), line: lineAt(n) };
  };
  /** What a name stands for, past any `module.exports` that hands it on. */
  const symbolOf = (name: ts.Node, depth = 0): ts.Symbol | undefined => {
    const s = symbolAt(name), handed = s?.declarations?.[0] && handedOut(s.declarations[0]);
    return handed && handed !== name && depth < 5 ? symbolOf(handed, depth + 1) : s;
  };
  const declOf = (n: ts.Node) => { const name = nameOf(n); return name && symbolOf(name)?.declarations?.[0]; };
  /** What a name was first set to. */
  const madeOf = (n: ts.Node) => {
    const d = declOf(n), set = d && [d, d.parent].find((x): x is ts.BinaryExpression => x && ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken); // `exports.a = value`
    if (set) return strip(set.right);
    return d && (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer ? strip(d.initializer) : undefined;
  };
  const prop = (o: ts.Node | undefined, ...names: string[]) => {
    const p = o && ts.isObjectLiteralExpression(o) ? o.properties.find((x) => x.name && names.includes(x.name.getText())) : undefined;
    return p && (ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : ts.isMethodDeclaration(p) ? p : undefined);
  };

  /** The package that a value comes from: `express` for `express`, `express.Router()` and `new Hono().get()`. */
  const packageOf = (n: ts.Node): string => {
    const e = strip(n);
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'require' && e.arguments[0] && ts.isStringLiteral(e.arguments[0])) return e.arguments[0].text;
    if (ts.isCallExpression(e) || ts.isNewExpression(e) || ts.isPropertyAccessExpression(e) || ts.isAwaitExpression(e)) return packageOf(e.expression);
    const d = ts.isIdentifier(e) ? checker.getSymbolAtLocation(e)?.declarations?.[0] : undefined;
    if (!d) return '';
    const from = ts.findAncestor(d, ts.isImportDeclaration);
    if (from) return (from.moduleSpecifier as ts.StringLiteral).text;
    const v = ts.isBindingElement(d) ? d.parent.parent : d;
    const loaded = ts.isVariableDeclaration(v) && v.initializer ? strip(v.initializer) : undefined;
    return loaded && ts.isCallExpression(loaded) && loaded.expression.getText() === 'require' ? packageOf(loaded) : '';
  };

  /** An address as text, with a mark for each piece that is not known. A constant is known wherever it is declared. */
  const text = (n: ts.Node, given: Given): string => {
    const e = strip(n);
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => text(s.expression, given) + s.literal.text).join('');
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return text(e.left, given) + text(e.right, given);
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) return text(e.left, given);
    const symbol = ts.isIdentifier(e) ? symbolAt(e) : undefined;
    if (symbol && given.has(symbol)) return text(given.get(symbol)!, nobody);
    const type = checker.getTypeAtLocation(e);
    if (type.isStringLiteral()) return type.value;
    const name = nameOf(ts.isCallExpression(e) ? e.expression : e)?.getText() ?? '';
    return /(url|host|base|origin|api|prefix|server|domain)$/i.test(name) ? HOST : /(path|route|endpoint)$/i.test(name) ? PATH : VALUE;
  };
  const literal = (n: ts.Node | undefined) => { const t = n && text(n, nobody); return t && !/[\0\x01\x02]/.test(t) ? t : null; };

  /** The part that handles something: a function written in place, or the name of one. */
  const handler = (n: ts.Node, depth = 0): ts.Node | undefined => {
    const e = strip(n);
    if (isFunction(e)) return e;
    if (depth > 5) return;
    const type = checker.getTypeAtLocation(e);
    if (ts.isCallExpression(e)) {
      const callee = strip(e.expression);
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'bind') return handler(callee.expression, depth + 1);
      // `wrap(list)` is about `list`.
      return e.arguments.map((a) => handler(a, depth + 1)).findLast(Boolean) ?? (type.getCallSignatures().length ? handler(callee, depth + 1) : undefined);
    }
    const name = nameOf(e), made = isAny(type) ? madeOf(e) : undefined;
    if (!name || !(type.getCallSignatures().length || (made && ts.isCallExpression(made) && handler(made, depth + 1)))) return;
    return name;
  };
  /** The code that a handler is part of. */
  const spotOf = (by: ts.Node): Spot => {
    const [found] = isFunction(by) ? [] : targets(by);
    return found ? { id: found.id, line: found.file === pathOf(by) ? lineAt(by) : found.line } : around(by);
  };
  /** The functions written in an argument, also inside `wrap(...)`. */
  const inlineIn = (n: ts.Node): ts.FunctionLikeDeclaration[] => { const e = strip(n); return isFunction(e) ? [e] : ts.isCallExpression(e) ? [e.expression, ...e.arguments].flatMap(inlineIn) : ts.isPropertyAccessExpression(e) ? inlineIn(e.expression) : []; };

  // --- routes ---

  const isRouter = (n: ts.Node): boolean => {
    const e = strip(n);
    if (WEB.test(packageOf(e))) return true;
    if (ts.isCallExpression(e)) { const c = strip(e.expression); return ts.isPropertyAccessExpression(c) && /^(get|post|put|patch|delete|all|use|route)$/.test(c.name.text) && isRouter(c.expression); }
    const type = checker.getTypeAtLocation(e);
    if (!isAny(type)) return ROUTER.test(type.symbol?.name ?? '');
    const d = declOf(e), made = madeOf(e);
    if (made && WEB.test(packageOf(made))) return true;
    return ROUTER.test(nameOf(e)?.getText() ?? '') || (!!d && 'type' in d && !!d.type && ROUTER.test((d.type as ts.Node).getText().replace(/<[^]*$/, '')));
  };

  /** The router that a chain of calls is about, also when the chain is what the variable is set to. */
  const routerIn = (n: ts.Node): ts.Symbol | undefined => {
    let e = strip(n);
    while (ts.isCallExpression(e) && ts.isPropertyAccessExpression(strip(e.expression))) e = strip((strip(e.expression) as ts.PropertyAccessExpression).expression);
    const name = nameOf(e);
    if (name) return symbolOf(name);
    while (e.parent && (ts.isPropertyAccessExpression(e.parent) || ts.isCallExpression(e.parent))) e = e.parent;
    return ts.isVariableDeclaration(e.parent) ? checker.getSymbolAtLocation(e.parent.name) : undefined;
  };

  /** The router that is mounted: by its name, as `users.routes()`, or made by a function that returns it. */
  const mounted = (n: ts.Node): ts.Symbol | undefined => {
    const e = strip(n);
    if (!ts.isCallExpression(e)) return isRouter(e) ? routerIn(e) : undefined;
    const callee = strip(e.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'routes') return mounted(callee.expression);
    const made = functionOf(callee);
    let found: ts.Symbol | undefined;
    if (made) each(made, (r) => { if (ts.isReturnStatement(r) && r.expression && ts.isIdentifier(strip(r.expression)) && isRouter(r.expression)) found ??= routerIn(r.expression); });
    return found;
  };

  const functionOf = (callee: ts.Node) => { const d = declOf(callee); return isFunction(d) ? d : isFunction(madeOf(callee)) ? madeOf(callee) as ts.FunctionLikeDeclaration : undefined; };

  /**
   * The routes and mounted routers written in a file.
   * shortcut: `router.route('/x').get(handler)`, a path or prefix that is computed, and folders that are loaded by name are not followed, so such routes are missing or lack their prefix. Read them here if a repository relies on them.
   */
  const scanned = new Map<ts.SourceFile, { routes: Route[]; mounts: Mount[] }>();
  const scan = (sf: ts.SourceFile) => {
    const before = scanned.get(sf);
    if (before) return before;
    const routes: Route[] = [], mounts: Mount[] = [];
    scanned.set(sf, { routes, mounts });
    each(sf, (n) => {
      const callee = ts.isCallExpression(n) ? strip(n.expression) : undefined;
      if (!ts.isCallExpression(n) || !callee || !ts.isPropertyAccessExpression(callee) || !/^(get|post|put|patch|delete|all|use|route|register)$/.test(callee.name.text) || !n.arguments.length || !isRouter(callee.expression)) return;
      const verb = callee.name.text, [first, ...rest] = n.arguments, at = key(n), router = routerIn(callee.expression);
      const set = router?.declarations?.[0], made = set && ts.isVariableDeclaration(set) && set.initializer ? strip(set.initializer) : undefined;
      // `new Router({ prefix: '/users' })`
      const own = made && ts.isNewExpression(made) ? literal(prop(made.arguments?.[0], 'prefix')) ?? '' : '';
      const add = (method: string, path: string | null, handlers: (ts.Node | undefined)[]) => {
        const given = handlers.filter((h) => h !== undefined), by = given.map((h) => handler(h)).findLast(Boolean);
        if (by && path?.startsWith('/')) routes.push({ router, at, call: n, by, inline: given.flatMap(inlineIn), method, path: own + path });
      };

      const options = strip(first);
      if (verb === 'route' && ts.isObjectLiteralExpression(options)) {
        const method = prop(options, 'method');
        for (const m of method && ts.isArrayLiteralExpression(method) ? method.elements : [method]) add(literal(m)?.toUpperCase() ?? 'ANY', literal(prop(options, 'url', 'path')), [prop(options, 'handler')]);
        return;
      }
      if (verb === 'register') {
        const plugin = functionOf(first)?.parameters[0], symbol = plugin && checker.getSymbolAtLocation(plugin.name);
        if (symbol) mounts.push({ onto: router, at, path: literal(prop(rest[0], 'prefix')) ?? '', router: symbol });
        return;
      }
      const path = ts.isStringLiteralLike(options) ? options.text : null;
      if (verb === 'use' || verb === 'route') {
        const inner = (path === null ? [...n.arguments] : rest).flatMap((a) => mounted(a) ?? []);
        for (const r of inner) mounts.push({ onto: router, at, path: own + (path ?? ''), router: r });
        if (inner.length || verb === 'route') return;
      }
      add(verb === 'all' || verb === 'use' ? 'ANY' : verb.toUpperCase(), path, rest);
    });
    return scanned.get(sf)!;
  };

  const inlineRoutes = (sf: ts.SourceFile): InlineRoute[] => [...Map.groupBy(scan(sf).routes.filter((r) => r.inline.length), (r) => r.call)].flatMap(([call, [first, ...more]]) => {
    const name = routeName([first, ...more].map((r) => r.method).join(','), first.path), callee = strip(call.expression) as ts.PropertyAccessExpression;
    return name ? [{ call, start: nameOf(callee.expression) ? call : callee.name, name, body: first.inline[0].body! }] : [];
  });

  const routeWire = (r: Route, prefix: string, on: string[]): Wire[] => {
    const name = routeName(r.method, prefix + r.path), spots = [r.by, ...r.inline.slice(0, 1)].map(spotOf); // what runs before a named handler counts too
    return name ? [...new Map(spots.map((s) => [s.id, s])).values()].map(({ id, line }) => ({ role: 'route', name, from: id, line, on: [r.at, ...on] })) : [];
  };
  /** What a mounted router answers. It is told by the file that mounts it, which imports it and so is read again when it changes. */
  const under = (m: Mount, prefix: string, on: string[]): Wire[] => {
    const sf = m.router.declarations?.[0]?.getSourceFile();
    if (!sf || !declare(sf) || on.includes(m.at)) return [];
    const { routes, mounts } = scan(sf), path = (prefix + m.path).replace(/\/$/, ''), next = [...on, m.at];
    return [...routes.filter((r) => r.router === m.router).flatMap((r) => routeWire(r, path, next)), ...mounts.filter((x) => x.onto === m.router).flatMap((x) => under(x, path, next))];
  };

  /** Next.js says a route by where the file is. */
  const nextRoutes = (path: string, sf: ts.SourceFile): Wire[] => {
    const app = /^(?:.*\/)?app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/.exec(path), pages = /^(?:.*\/)?pages\/(api(?:\/.*)?)\.[cm]?[jt]s$/.exec(path);
    const module = (app || (pages && !TEST.test(path))) && checker.getSymbolAtLocation(sf);
    if (!module) return [];
    const address = `/${app ? (app[1] ?? '').split('/').filter((p) => !/^(\(.*\)|@.*)$/.test(p)).join('/') : pages![1].replace(/\/index$/, '')}`;
    return checker.getExportsOfModule(module).flatMap((s) => {
      const name = app ? /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(s.name) && routeName(s.name, address) : s.name === 'default' && routeName('ANY', address);
      const d = (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s).declarations?.[0];
      if (!name) return [];
      const spot = around(d && declare(d.getSourceFile()) ? d : sf);
      return [{ role: 'route' as const, name, from: spot.id, line: spot.line }];
    });
  };

  // --- requests ---

  /** What an HTTP client puts before each address, or null if this is no client. */
  const client = (n: ts.Node, depth = 0): string | null => {
    const e = strip(n);
    if (depth > 5) return null;
    if (ts.isCallExpression(e)) {
      const c = strip(e.expression);
      if (ts.isIdentifier(c)) return packageOf(c) === 'supertest' ? '' : null;
      if (!ts.isPropertyAccessExpression(c) || !/^(create|extend)$/.test(c.name.text) || client(c.expression, depth + 1) === null) return null;
      const base = prop(e.arguments[0], 'baseURL', 'prefixUrl');
      return base ? text(base, nobody).replace(/^[\0\x02]/, HOST).replace(/\/$/, '') : '';
    }
    if (ts.isPropertyAccessExpression(e) && /^(window|globalThis|self)\.fetch$/.test(e.getText())) return '';
    if (ts.isIdentifier(e)) {
      if (CLIENTS.has(packageOf(e))) return '';
      const d = symbolAt(e)?.declarations?.[0];
      // One this repository wrote itself is only a client if it calls one. A `fetch` that is handed in is the real one.
      if (/^(fetch|\$fetch|axios|ky)$/.test(e.text) && !(d && declare(d.getSourceFile()) && !ts.isParameter(d) && !ts.isBindingElement(d))) return '';
    }
    const made = madeOf(e);
    return made && ts.isCallExpression(made) ? client(made, depth + 1) : null;
  };

  const sentBy = (n: ts.Node): Sent | null => {
    if (ts.isNewExpression(n)) return ts.isIdentifier(n.expression) && n.expression.text === 'EventSource' && n.arguments?.[0] ? { base: '', url: n.arguments[0], verb: 'GET' } : null;
    if (!ts.isCallExpression(n) || !n.arguments[0]) return null;
    const callee = strip(n.expression);
    const verb = ts.isPropertyAccessExpression(callee) ? /^(get|post|put|patch|delete|head|request)$/.exec(callee.name.text)?.[0] : undefined;
    const base = client(verb ? (callee as ts.PropertyAccessExpression).expression : callee);
    if (base === null) return null;
    const first = strip(n.arguments[0]), object = ts.isObjectLiteralExpression(first);
    const url = object ? prop(first, 'url') : first;
    return url && ts.isExpression(url) ? { base, url, verb: verb && verb !== 'request' ? verb.toUpperCase() : '', options: object ? first : n.arguments[1] } : null;
  };

  const methodOf = (o: ts.Expression | undefined, given: Given) => {
    if (!o) return 'GET';
    const options = strip(o), method = prop(options, 'method');
    if (!method) return ts.isObjectLiteralExpression(options) && !options.properties.some(ts.isSpreadAssignment) ? 'GET' : 'ANY';
    const name = text(method, given);
    return /^[a-z]+$/i.test(name) ? name.toUpperCase() : 'ANY';
  };
  const requestName = ({ base, url, verb, options }: Sent, given: Given) => {
    const address = text(url, given);
    return routeName(verb || methodOf(options, given), /^(\w+:|\x01)/.test(address) ? address : base && !address.startsWith('/') ? `${base}/${address}` : base + address);
  };

  const sends = new Map<ts.Node, Sent[]>();
  /**
   * The requests that a call makes through a function of this repository which puts a parameter into the address.
   * shortcut: one level, and only parameters with a plain name. Follow the inner calls too if wrappers around wrappers are common.
   */
  const through = (n: ts.CallExpression): (string | null)[] => {
    const wrapper = n.arguments.length ? functionOf(n.expression) : undefined;
    if (!wrapper || !declare(wrapper.getSourceFile())) return [];
    if (!sends.has(wrapper)) { const all: Sent[] = []; each(wrapper, (c) => { const s = sentBy(c); if (s) all.push(s); }); sends.set(wrapper, all); }
    if (!sends.get(wrapper)!.length) return [];
    const given: Given = new Map();
    wrapper.parameters.forEach((p, i) => { const value = n.arguments[i] ?? p.initializer, symbol = checker.getSymbolAtLocation(p.name); if (value && symbol) given.set(symbol, value); });
    return sends.get(wrapper)!.filter(({ url }) => {
      let says = false;
      const see = (c: ts.Node) => { const value = ts.isIdentifier(c) && given.get(symbolAt(c)!); if (value && KNOWN.test(text(value, nobody))) says = true; };
      see(url); each(url, see);
      return says;
    }).map((s) => requestName(s, given));
  };

  // --- events ---

  /** What a receiver is known to be: its class and the ones above it, or else where it was declared. */
  const thing = (n: ts.Node): string[] => {
    const e = strip(n), type = checker.getNonNullableType(checker.getTypeAtLocation(e));
    if (!isAny(type)) {
      const chain: string[] = [];
      const climb = (t: ts.Type) => {
        const [d, ...more] = (t.isIntersection() ? t.types[0] : t).symbol?.declarations ?? [];
        const own = [d, ...more].find((x) => x && ts.isClassLike(x)) as ts.ClassLikeDeclaration | undefined;
        const id = !d ? '' : !declare(d.getSourceFile()) ? 'dom' : own ? key(own) : '';
        if (!id || chain.includes(id)) return;
        chain.push(id);
        if (id !== 'dom') for (const h of own!.heritageClauses ?? []) for (const x of h.types) climb(checker.getTypeAtLocation(x));
      };
      climb(type);
      return chain;
    }
    const d = declOf(e), made = madeOf(e);
    return d ? [`${made && EMITTERS.has(packageOf(made)) ? '' : '?'}${key(d)}`] : [];
  };

  const eventIn = (n: ts.CallExpression): Wire[] => {
    const callee = strip(n.expression), [first, ...rest] = n.arguments;
    if (!first || !ts.isPropertyAccessExpression(callee)) return [];
    const verb = callee.name.text;
    let role: 'emit' | 'listen' = 'emit', said: ts.Node | undefined = first, spot: Spot | undefined = around(n);
    if (verb === 'dispatchEvent') {
      const event = ts.isNewExpression(strip(first)) ? strip(first) : madeOf(first);
      said = event && ts.isNewExpression(event) && /^(Custom)?Event$/.test(event.expression.getText()) ? event.arguments?.[0] : undefined;
    } else if (/^(on|once|addListener|prependListener|addEventListener)$/.test(verb)) {
      role = 'listen';
      const by = rest.map((a) => handler(a)).findLast(Boolean);
      spot = by && spotOf(by);
    } else if (verb !== 'emit') return [];
    const name = spot && literal(said);
    if (!name) return [];
    const on = thing(callee.expression);
    return [{ role, name, from: spot!.id, line: spot!.line, ...(on.length && { on }) }];
  };

  const wiresIn = (path: string, sf: ts.SourceFile) => {
    const { routes, mounts } = scan(sf);
    const found = [...nextRoutes(path, sf), ...routes.flatMap((r) => routeWire(r, '', [])),
      // A test that mounts a router somewhere else does not move it.
      ...mounts.filter((m) => !TEST.test(path) || m.router.declarations?.[0]?.getSourceFile() === sf).flatMap((m) => under(m, '', []))];
    each(sf, (n) => {
      const sent = sentBy(n);
      const names = sent ? [requestName(sent, nobody)] : ts.isCallExpression(n) ? through(n) : [];
      if (names.length) { const { id, line } = around(n); for (const name of new Set(names)) if (name) found.push({ role: 'request', name, from: id, line }); }
      if (ts.isCallExpression(n)) found.push(...eventIn(n));
    });
    return found;
  };
  return { wiresIn, inlineRoutes };
}
