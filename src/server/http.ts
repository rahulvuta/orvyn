import { watchSessions } from './session-watch.ts';
import {commits,commitDiff} from './recovery.ts';
import { sessionLibrary } from './sessions.ts';
import { timingSafeEqual } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import type { LiveMessage, Provider, ProviderInfo } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import { asBudget, UserError, type Engine } from './engine.ts';
import type { Guests } from './guests.ts';
import type { Team } from './team.ts';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

const same = (a: string, b: string) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y); };

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  let body = '';
  for await (const chunk of req.setEncoding('utf8')) {
    body += chunk;
    if (body.length > 200_000) throw new UserError('That is too long.');
  }
  let value: unknown;
  try { value = JSON.parse(body); } catch { throw new UserError('Expected JSON.'); }
  if (typeof value !== 'object' || value === null) throw new UserError('Expected JSON.');
  return value;
}

const text = (v: unknown, name: string) => { if (typeof v !== 'string') throw new UserError(`${name} must be text.`); return v; };
const number = (v: unknown, name: string) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new UserError(`${name} must be a number.`); return v; };

/** What a route returns when the answer is a page to save and not JSON. */
export class Download {
  name: string;
  body: string;
  constructor(name: string, body: string) { this.name = name; this.body = body; }
}

/** A feature's own API. Return undefined when the path is not yours. */
export type Route = (method: string, path: string[], body: Record<string, any>) => Promise<object | undefined>;

/**
 * Only this machine's browser, holding this launch's key, may talk to the service.
 * The key arrives once in the opening link and is kept in a cookie scripts cannot read.
 */
export function createServer(o: { engine: Engine; adapters: Record<Provider, Adapter>; key: string; port: () => number; web: string; routes?: Route[]; team?: Team; guests?: Guests; /** Called when a browser opens the live stream. */ watched?: () => void; /** Stands in for reading the user's own sessions. */ readers?: Parameters<typeof sessionLibrary>[1] }) {
  const { engine } = o;
  const lookup = sessionLibrary(engine, o.readers);
  const files = new Map<string, Buffer>();
  if (existsSync(o.web)) for (const f of readdirSync(o.web, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) { const p = join(f.parentPath, f.name); files.set(p.slice(o.web.length), readFileSync(p)); }
  }

  const checks = new Map<Provider, Promise<ProviderInfo>>();
  const provider = async (p: Provider) => {
    const check = checks.get(p) ?? o.adapters[p].check();
    checks.set(p, check);
    const info = await check;
    if (info.problem && checks.get(p) === check) checks.delete(p); // so fixing it and trying again works
    return info;
  };

  const cookie = () => `orvyn_${o.port()}`;
  const hasKey = (req: IncomingMessage) => (req.headers.cookie ?? '').split('; ').some((c) => { const [k, v = ''] = c.split('='); return k === cookie() && same(v, o.key); });

  function stream(req: IncomingMessage, res: ServerResponse, url: URL) {
    const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new UserError('Bad event id.');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const send = (m: LiveMessage) => { res.write(`${m.kind === 'event' ? `id: ${m.event.id}\n` : ''}data: ${JSON.stringify(m)}\n\n`); };
    res.write(': connected\n\n');
    for (const m of engine.since(after)) send(m);
    send({ kind: 'plans', plans: engine.plans() }); // not in the event log, so a returning browser gets them whole
    send({ kind: 'overlaps', overlaps: engine.overlaps() });
    send({ kind: 'previews', previews: engine.previews() });
    send({ kind: 'assumptions', assumptions: engine.assumptions() });
    const stop = engine.subscribe(send);
    const beat = setInterval(() => res.write(': \n\n'), 20_000);
    res.on('close', () => { stop(); clearInterval(beat); });
    o.watched?.();
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const [, , area, id, action] = url.pathname.split('/');
    if (req.method === 'GET') {
      if (area === 'state') return engine.state();
      if (area === 'session-events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write(': connected\n\n');
        const stop = watchSessions((provider) => res.write('data: ' + provider + '\n\n'));
        const beat = setInterval(() => res.write(': \n\n'), 20000);
        res.on('close', () => { stop(); clearInterval(beat); });
        return;
      }
      if (area === 'events') return stream(req, res, url);
      if (area === 'providers') return Promise.all([provider('claude'), provider('codex')]);
      if (area === 'agents' && action === 'history') return engine.history(id);
      if (area === 'agents' && action === 'diff') return { diff: await engine.changes(id) };
    }
    const b = req.method === 'POST' ? await readJson(req) : {};
    for (const route of o.routes ?? []) {
      const result = await route(req.method ?? '', url.pathname.split('/').slice(2), b);
      if (result) return result;
    }
    if (req.method === 'POST') {
      if(area==='repository-history'){
        const path=engine.project()?.path
        if(!path||b.project!==path)throw new UserError('The project changed.')
        if(b.provider==='git'){
          if(b.hash!==undefined){
            const diff=await commitDiff(path,text(b.hash,'Commit'))
            if(engine.project()?.path!==path)throw new UserError('The project changed.')
            return {diff}
          }
          const rows=await commits(path)
          if(engine.project()?.path!==path)throw new UserError('The project changed.')
          return {rows}
        }
        if(b.provider!=='claude'&&b.provider!=='codex')throw new UserError('Unknown provider.')
        if(!Number.isInteger(b.offset)||b.offset<0||b.offset>=100)throw new UserError('Invalid page.')
        return lookup(b.provider,path,undefined,false,undefined,b.offset)
      }
      if (area === 'sessions') {
        if (b.provider !== 'claude' && b.provider !== 'codex') throw new UserError('Unknown provider.');
        return lookup(b.provider, text(b.project,'Project'), b.id === undefined ? undefined : text(b.id,'Session'), true, b.child===undefined?undefined:text(b.child,'Subagent'));
      }
      if (area === 'project') { await engine.openProject(text(b.path, 'Path'), b.setupCommand === undefined ? undefined : text(b.setupCommand, 'Setup command'), b.checkCommand === undefined ? undefined : text(b.checkCommand, 'Check command')); return engine.state(); }
      if (area === 'agents' && !id) {
        const any = b.provider === 'auto' && b.forkId === undefined && !!o.team; // a copied session stays with its provider
        if (!any && b.provider !== 'claude' && b.provider !== 'codex') throw new UserError('Choose Claude or Codex.');
        const role = o.team?.roles.current(text(b.role ?? 'worker', 'Role'));
        const pick = any || b.model === 'auto' ? await o.team?.auto.pick({ task: text(b.task, 'Task'), role, only: any ? null : b.provider, check: provider }) : undefined;
        const { provider: to, model } = pick ?? b as { provider: Provider; model: unknown };
        const info = await provider(to);
        if (info.problem) throw new UserError(info.problem);
        if (typeof model !== 'string' || !info.models.some((m) => m.id === model)) throw new UserError('Choose a model from the list.');
        const forkId = b.forkId === undefined ? undefined : text(b.forkId, 'Session');
        if (forkId !== undefined) await lookup(to, text(b.project,'Project'), forkId);
        return { id: await engine.createAgent({ forkId, provider: to, model, task: text(b.task, 'Task'), role, chosen: pick?.reason, budget: asBudget(b.budget ?? null) }) };
      }
      if (area === 'agents' && action === 'message') return engine.message(id, text(b.text, 'Message')), {};
      if (area === 'agents' && action === 'submit') return engine.submitChange(id, text(b.summary, 'Summary'));
      if (area === 'agents' && action === 'interrupt') return await engine.interrupt(id), {};
      if (area === 'agents' && action === 'budget') return engine.setBudget(id, asBudget(b.budget)), {};
      if (area === 'agents' && action === 'stop') return engine.stop(id), {};
      if (area === 'agents' && action === 'name') return engine.setName(id, text(b.name, 'Name')), {};
      if (area === 'agents' && action === 'position') return engine.place(id, number(b.x, 'x'), number(b.y, 'y')), {};
      if (area === 'approvals' && id && !action) {
        if (typeof b.allow !== 'boolean') throw new UserError('Choose allow or decline.');
        return engine.decide(id, { allow: b.allow }), {};
      }
    }
    return null;
  }

  return http.createServer(async (req, res) => {
    const json = (status: number, body: unknown) => { if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      const host = `127.0.0.1:${o.port()}`;
      const { origin } = req.headers;
      if (req.headers.host !== host) return json(403, { error: 'Open Orvyn at the address it printed.' });
      if (o.team && req.url === '/mcp') {
        // For agents, not browsers: they prove who they are with a token, and never send an Origin.
        if (origin) return json(403, { error: 'Requests from websites are refused.' });
        if (req.method !== 'POST') return json(405, { error: 'Use POST.' });
        const guest = o.guests?.caller(req.headers.authorization);
        if (guest) return await o.guests!.handle(guest, req, res, await readJson(req));
        const caller = o.team.mcp.caller(req.headers.authorization);
        if (!caller) return json(401, { error: 'This token is not valid.' });
        return await o.team.mcp.handle(caller, req, res, await readJson(req));
      }
      if (origin ? origin !== `http://${host}` : req.method !== 'GET') return json(403, { error: 'Requests from other sites are refused.' });
      res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const url = new URL(req.url ?? '/', `http://${host}`);
      const key = url.searchParams.get('key');
      if (url.pathname === '/' && key !== null && same(key, o.key)) {
        res.writeHead(303, { Location: '/', 'Set-Cookie': `${cookie()}=${o.key}; HttpOnly; SameSite=Strict; Path=/` });
        return void res.end();
      }
      if (!hasKey(req)) return json(401, { error: 'Orvyn was restarted. Open the new link it printed in the terminal.' });
      if (url.pathname.startsWith('/api/')) {
        const result = await api(req, res, url);
        if (result === undefined) return; // the live stream stays open
        if (result instanceof Download) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename="${result.name}"`, 'Cache-Control': 'no-store' });
          return void res.end(result.body);
        }
        return result === null ? json(404, { error: 'Not found.' }) : json(200, result);
      }
      const name = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = req.method === 'GET' ? files.get(name) : undefined;
      if (!file) return json(404, { error: 'Not found.' });
      res.writeHead(200, { 'Content-Type': TYPES[extname(name)] ?? 'application/octet-stream' });
      res.end(file);
    } catch (e) {
      if (e instanceof UserError) return json(400, { error: e.message });
      console.error(e);
      json(500, { error: `Something broke inside Orvyn: ${(e as Error).message}` });
    }
  });
}
