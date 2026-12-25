import { execFile, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { Limit, Limits, ProviderInfo, Usage } from '../../shared/types.ts';
import { launch, usable } from '../outside.ts';
import { writesInside } from '../worktrees.ts';
import { cheap, INSTRUCTIONS, offered, SMALL, type Adapter, type Ask, type OpenOptions, type Session } from './adapter.ts';

// Shapes follow `codex app-server generate-ts`, version 0.164.
type Msg = any;

const REPLY_LIMIT = 30_000;

/** One `codex app-server` process, speaking JSON-RPC over stdio. */
async function connect(on: { notice(m: Msg): void; ask(m: Msg): Promise<Msg>; exit(reason: string): void }, token = '') {
  const child = spawn('codex', ['app-server', '--disable', 'plugins', '--disable', 'apps'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ORVYN_AGENT_TOKEN: token } });
  const pending = new Map<number, { ok(v: Msg): void; fail(e: Error): void }>();
  let nextId = 0;
  let ended = false;
  const write = (m: Msg) => { if (!ended) child.stdin.write(JSON.stringify(m) + '\n'); };
  const end = (reason: string) => {
    if (ended) return;
    ended = true;
    for (const p of pending.values()) p.fail(new Error(reason));
    pending.clear();
    on.exit(reason);
  };
  child.on('error', (e: NodeJS.ErrnoException) => end(e.code === 'ENOENT' ? 'Codex is not installed. Run `npm install -g @openai/codex`.' : e.message));
  child.on('exit', () => end('Codex stopped unexpectedly.'));
  child.stdin.on('error', () => {}); // the exit handler reports it
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m: Msg;
    try { m = JSON.parse(line); } catch { return; }
    if (m.method && m.id !== undefined) {
      on.ask(m).then((result) => write({ id: m.id, result }), (e) => write({ id: m.id, error: { code: -32601, message: e.message } }));
    } else if (m.id !== undefined) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.fail(new Error(m.error.message)); else p?.ok(m.result);
    } else on.notice(m);
  });
  const request = (method: string, params: Msg = {}) => new Promise<Msg>((ok, fail) => {
    if (ended) return fail(new Error('Codex is not running.'));
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`Codex did not answer ${method}.`)); }, REPLY_LIMIT);
    pending.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, fail: (e) => { clearTimeout(timer); fail(e); } });
    write({ id, method, params });
  });
  const close = () => { ended = true; child.kill(); };
  try {
    await request('initialize', { clientInfo: { name: 'orvyn', title: 'Orvyn', version: '0.0.0' }, capabilities: null });
  } catch (e) { close(); throw e; }
  write({ method: 'initialized' });
  return { request, close };
}

const summary = (item: Msg): string | null => {
  switch (item.type) {
    case 'commandExecution': return `$ ${item.command}`;
    case 'fileChange': return `Edit ${item.changes.map((c: Msg) => c.path).join(', ')}`;
    case 'mcpToolCall': return `${item.server}: ${item.tool}`;
    case 'webSearch': return `Search the web: ${item.query ?? ''}`;
    default: return null;
  }
};

/** Codex names a window only by its length. */
const span = (minutes: unknown) => typeof minutes !== 'number' ? 'Window of unknown length' : minutes % 1440 === 0 ? `${minutes / 1440} days` : minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
export function codexLimits(r: Msg): Limit[] {
  const many = Object.values<Msg>(r.rateLimitsByLimitId ?? {});
  const buckets = many.length ? many : [r.rateLimits];
  return buckets.flatMap((b) => [b?.primary, b?.secondary].filter(Boolean).map((w: Msg) => ({
    name: [buckets.length > 1 && (b.limitName ?? b.limitId), span(w.windowDurationMins)].filter(Boolean).join(', '),
    used: typeof w.usedPercent === 'number' ? w.usedPercent : null,
    resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null,
  })));
}

export const quiet = () => connect({ notice() {}, ask: async () => { throw new Error('unsupported'); }, exit() {} });

export const codex: Adapter = {
  provider: 'codex',

  async check(): Promise<ProviderInfo> {
    const info: ProviderInfo = { provider: 'codex', version: '', models: [], problem: null };
    try {
      info.version = (await promisify(execFile)('codex', ['--version']).catch(() => ({ stdout: '' }))).stdout.trim();
      const c = await quiet();
      try {
        const [{ account, requiresOpenaiAuth }, { data }] = await Promise.all([c.request('account/read'), c.request('model/list')]);
        if (!account && requiresOpenaiAuth) info.problem = 'Codex is signed out. Run `codex login`.';
        const models = data.filter((m: Msg) => !m.hidden).sort((a: Msg, b: Msg) => Number(b.isDefault) - Number(a.isDefault));
        info.models = offered('codex', models.map((m: Msg) => ({ id: m.model, label: m.displayName })));
      } finally { c.close(); }
    } catch (e) { info.problem = (e as Error).message; }
    return info;
  },

  async limits(): Promise<Limits> {
    let limits: Limit[] = [], problem: string | null = null;
    try {
      const c = await quiet();
      try { limits = codexLimits(await c.request('account/rateLimits/read')); } finally { c.close(); }
      if (!limits.length) problem = 'Codex reported no limits for this account.';
    } catch (e) { problem = `Codex gave no limits: ${(e as Error).message}`; }
    return { source: 'Codex app-server', at: Date.now(), limits, problem };
  },

  async ask(instructions, text) {
    let said = '', finish = (_?: Error) => {};
    const ended = new Promise<void>((ok, fail) => { finish = (e) => (e ? fail(e) : ok()); });
    ended.catch(() => {}); // it may fail before anyone waits for it
    const c = await connect({
      notice({ method, params }) {
        if (method === 'item/completed' && params.item.type === 'agentMessage') said = params.item.text;
        if (method === 'turn/completed') finish(params.turn.status === 'completed' ? undefined : new Error(params.turn.error?.message ?? 'Codex gave no answer.'));
      },
      ask: async () => { throw new Error('unsupported'); },
      exit: (reason) => finish(new Error(reason)),
    });
    const timer = setTimeout(() => finish(new Error('Codex took too long.')), 60_000);
    try {
      const { config: current } = await c.request('config/read', { includeLayers: false });
      const config = Object.fromEntries(Object.keys(current.mcp_servers ?? {}).map((name) => [`mcp_servers.${name}.enabled`, false]));
      const { thread } = await c.request('thread/start', { cwd: tmpdir(), model: SMALL.codex, ephemeral: true, approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'read-only', baseInstructions: instructions, config });
      await c.request('turn/start', { threadId: thread.id, effort: 'low', input: [{ type: 'text', text, text_elements: [] }] });
      await ended;
      return said;
    } finally { clearTimeout(timer); c.close(); }
  },

  async open(o: OpenOptions): Promise<Session> {
    let threadId = '';
    let turnId = '';
    const commands = new Set<string>(); // still running, also after the turn that started them
    const edits = new Map<string, Msg[]>(); // file changes by item, since approval requests only carry the item id
    let total: Usage | null = null; // thread totals already reported
    let latest: Usage | null = null;
    const usage = (t: Msg): Usage => ({ input: t.inputTokens, cached: t.cachedInputTokens, output: t.outputTokens });
    const minus = (a: Usage, b: Usage): Usage => ({ input: a.input - b.input, cached: a.cached - b.cached, output: a.output - b.output });

    let outside = usable(o);
    const c = await connect({
      exit: (reason) => o.onEvent({ type: 'closed', reason }),
      notice({ method, params }) {
        if (method === 'mcpServer/startupStatus/updated' && outside.some((s) => s.name === params.name)) { // may come before the thread's id
          if (params.status === 'failed') o.onEvent({ type: 'notice', text: `Working without the tool server ${params.name}: ${params.error ?? 'it did not start'}. Test it under Roles, Outside tools.` });
          return;
        }
        if (params?.threadId !== undefined && params.threadId !== threadId) return;
        // Fail closed: personal tool servers must never reach an agent.
        if (method === 'mcpServer/startupStatus/updated') { 
          const ours = o.mcp && params.name === 'orvyn';
          const reason = !ours && params.status === 'ready' ? `Stopped: Codex loaded the tool server ${params.name}, which Orvyn did not allow.`
            : ours && params.status === 'failed' ? "Stopped: Codex could not reach Orvyn's tools." : '';
          if (reason) { c.close(); o.onEvent({ type: 'closed', reason }); }
        }
        else if (method === 'turn/started') turnId = params.turn.id;
        else if (method === 'item/agentMessage/delta') o.onEvent({ type: 'delta', text: params.delta });
        else if (method === 'thread/tokenUsage/updated') {
          const { total: t, last } = params.tokenUsage;
          total ??= minus(usage(t), usage(last)); // a resumed thread already has history
          latest = usage(t);
          o.onEvent({ type: 'spending', usage: minus(latest, total) });
        } else if (method === 'item/started' || method === 'item/completed') {
          const { item } = params;
          const done = method === 'item/completed';
          if (item.type === 'fileChange') edits.set(item.id, item.changes);
          if (item.type === 'commandExecution') { if (done) commands.delete(item.id); else commands.add(item.id); }
          if (item.type === 'agentMessage') { if (done && item.text) o.onEvent({ type: 'text', text: item.text }); return; }
          const text = summary(item);
          if (!text) return;
          const failed = item.status === 'failed' || item.status === 'declined' || (item.exitCode ?? 0) !== 0;
          o.onEvent({ type: 'tool', id: item.id, summary: text, state: !done ? 'started' : failed ? 'failed' : 'ok', output: done ? item.aggregatedOutput ?? item.error?.message ?? item.result?.content?.map((x: Msg) => x.text ?? '').join('\n') : undefined });
        } else if (method === 'turn/completed') {
          turnId = '';
          if (latest && total) { o.onEvent({ type: 'usage', usage: minus(latest, total) }); total = latest; }
          const { status, error } = params.turn;
          o.onEvent({ type: 'turn_ended', outcome: status === 'completed' || status === 'interrupted' ? status : 'failed', error: error?.message });
        }
      },
      async ask({ method, params }) {
        const put = async (ask: Ask) => ({ decision: (await o.onApproval(ask)).allow ? 'accept' : 'decline' });
        if (method === 'item/commandExecution/requestApproval') {
          const host = params.networkApprovalContext && `Network access: ${JSON.stringify(params.networkApprovalContext)}`;
          const input = params.kind === 'writeStdin' ? 'Type into a running command: ' : '';
          return put({ kind: 'command', action: input + [params.command, host].filter(Boolean).join('\n') || 'Codex did not say what it wants to run.', cwd: params.cwd ?? o.cwd, reason: params.reason ?? '' });
        }
        if (method === 'item/fileChange/requestApproval') {
          // Same rule as Claude: edits inside the worktree are the job, edits outside never happen.
          const changes = edits.get(params.itemId) ?? [];
          const paths = changes.flatMap((e) => [e.path, e.kind.move_path].filter(Boolean));
          return { decision: o.access === 'write' && !params.grantRoot && paths.length > 0 && paths.every((p) => writesInside(o.cwd, p)) ? 'accept' : 'decline' };
        }
        if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
        if (method === 'mcpServer/elicitation/request') {
          const from = outside.find((s) => s.name === params.serverName)?.name;
          if (from) {
            // A server may also ask for typed input or open a page. Orvyn has no screen for that.
            if (params.mode === 'url' || Object.keys(params.requestedSchema?.properties ?? {}).length) return { action: 'decline', content: null, _meta: null };
            const { decision } = await put({ kind: 'outside', action: `${from}: ${params.message} ${JSON.stringify(params._meta?.tool_params ?? {}, null, 2)}`, cwd: o.cwd, reason: '' });
            return { action: decision, content: decision === 'accept' ? {} : null, _meta: null };
          }
          // Codex asks before every tool call. Only Orvyn's own server is trusted: it checks the role itself.
          const ours = o.mcp && params.serverName === 'orvyn';
          return { action: ours ? 'accept' : 'decline', content: ours ? {} : null, _meta: null };
        }
        throw new Error('Orvyn does not support this request.');
      },
    }, o.mcp?.token);

    try {
      // Codex does not keep these with the thread, so both start and resume must send them.
      const { config: current } = await c.request('config/read', { includeLayers: false });
      // Codex would mix these settings with yours, so your own server of the same name stays off and ours is left out.
      outside = outside.filter((s) => {
        const mine = Object.hasOwn(current.mcp_servers ?? {}, s.name);
        if (mine) o.onEvent({ type: 'notice', text: `Working without the tool server ${s.name}: your own Codex settings have one with that name. Add it to Orvyn under another name.` });
        return !mine;
      });
      const config: Msg = cheap() ? { model_reasoning_effort: 'low' } : {};
      for (const name of Object.keys(current.mcp_servers ?? {})) config[`mcp_servers.${name}.enabled`] = false;
      if (o.mcp) { delete config['mcp_servers.orvyn.enabled']; config['mcp_servers.orvyn'] = { url: o.mcp.url, bearer_token_env_var: 'ORVYN_AGENT_TOKEN' }; }
      for (const s of outside) config[`mcp_servers.${s.name}`] = {
        ...(s.url ? { url: s.url, ...(s.key && { bearer_token_env_var: s.key }) } : { ...launch(s), ...(s.key && { env_vars: [s.key] }) }),
        required: false, default_tools_approval_mode: 'prompt', // otherwise a tool that calls itself read-only may run without asking
      };
      const settings = { cwd: o.cwd, model: o.model, approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: o.access === 'read' ? 'read-only' : 'workspace-write', developerInstructions: `${INSTRUCTIONS}\n\n${o.instructions}`, config };
      const { thread } = await c.request(o.forkId ? 'thread/fork' : o.resumeId ? 'thread/resume' : 'thread/start', o.forkId || o.resumeId ? { threadId: o.forkId ?? o.resumeId, ...settings } : settings);
      if (o.forkId && (!thread.id || thread.id === o.forkId)) throw new Error('Codex did not create an independent thread.');
      threadId = thread.id;
      o.onEvent({ type: 'session', id: threadId });
    } catch (e) { c.close(); throw e; }

    return {
      async send(text) { turnId = (await c.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] })).turn.id; },
      async interrupt() { if (turnId) await c.request('turn/interrupt', { threadId, turnId }); },
      busy: () => commands.size > 0,
      close: c.close,
    };
  },
};
