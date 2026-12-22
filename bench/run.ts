// Runs real agents on the benchmark tasks. Each run saves a file in bench/results, so it can stop and go on later.
//   node bench/run.ts --provider claude --model haiku [--repeats 3] [--task id] [--stop-at 80] [--out folder]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { claude } from '../src/server/adapters/claude.ts';
import { codex } from '../src/server/adapters/codex.ts';
import { cheap, type Adapter } from '../src/server/adapters/adapter.ts';
import { giveContext } from '../src/server/context.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { Graph } from '../src/server/graph.ts';
import { graphTools } from '../src/server/graph-tools.ts';
import { createServer } from '../src/server/http.ts';
import { createTeam } from '../src/server/team.ts';
import type { Provider, Usage } from '../src/shared/types.ts';
import { allowed } from './guard.ts';
import { grade, instructions, prepare, START, tasks, type Grade } from './tasks.ts';

export type Arm = 'plain' | 'orvyn';
export type Result = {
  task: string; arm: Arm; repeat: number; provider: Provider; model: string; effort: 'low' | 'default'; version: string; start: string; at: string;
  /** All three checks of the grade. */
  passed: boolean; grade: Grade;
  /** How the agent's turn ended: completed, paused by a limit, or out of time. */
  ended: string;
  usage: Usage | null; seconds: number;
  /** Tools it used, those that only look at code, and the different files it opened by name. */
  steps: number; looks: number; files: number; graphCalls: number;
  /** Which graph tools those calls were. The first 18 runs did not save it. */
  graphTools?: string[];
  /** What Orvyn's context costs before the agent starts. Zero in the plain arm. */
  indexSeconds: number; packTokens: number;
  declined: string[];
};

const LIMIT = 15 * 60_000;
const TOOLS = ['query_graph', 'get_impact', 'get_context', 'check_change'];

/** One agent, one task, in its own copy of the repository. Both arms go through the same engine and get the same instructions. */
export async function runOne(o: { task: string; arm: Arm; repeat: number; adapter: Adapter; model: string; version: string }): Promise<{ result: Result; patch: string }> {
  const { root, repo } = await prepare(o.task);
  const db = openDb(join(root, 'home/orvyn.db'));
  let opened = 0;
  const timed: Adapter = { ...o.adapter, open: (x) => { opened = Date.now(); return o.adapter.open(x); } };
  const adapters = { claude: timed, codex: timed };
  const engine = new Engine({ db, home: join(root, 'home'), adapters });
  const graph = new Graph({ engine, file: join(root, 'home/graph.db') });
  let port = 0;
  const probe = http.createServer();
  await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', ok));
  port = (probe.address() as AddressInfo).port;
  await new Promise((ok) => probe.close(ok));
  if (o.arm === 'orvyn') giveContext({ engine, graph, db });
  const team = createTeam({ engine, db, adapters, url: `http://127.0.0.1:${port}/mcp`, tools: graphTools({ graph, db }) });
  const server = createServer({ engine, adapters, key: 'unused', port: () => port, web: join(root, 'none'), team });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  try {
    const role = team.roles.save({ name: 'Bench', instructions: 'You build one task. Read the code it touches, make the smallest change that fully does it, add or update tests for new behavior, and run the checks the repository has.', provider: null, model: '', access: 'write', tools: o.arm === 'orvyn' ? TOOLS : [] });
    await engine.openProject(repo, 'npm ci --prefer-offline --no-audit --no-fund', '');
    const indexing = Date.now();
    if (o.arm === 'orvyn') await graph.refresh();
    const indexSeconds = o.arm === 'orvyn' ? (Date.now() - indexing) / 1000 : 0;

    const declined: string[] = [];
    const ended = Promise.withResolvers<{ status: string; detail: string }>();
    engine.subscribe((m) => {
      if (m.kind !== 'event') return;
      const { event, agent, approval } = m;
      if (approval?.state === 'pending' && event.data.state === 'pending') {
        const allow = approval.kind === 'command' && allowed(approval.action, agent.worktree!);
        if (!allow) declined.push(approval.action.replaceAll(agent.worktree!, '.').slice(0, 300));
        setImmediate(() => { try { engine.decide(approval.id, { allow, note: allow ? undefined : 'Nobody is here to approve this. You may read files in your worktree and run its tests and type check. Go on without it.' }); } catch { /* the turn ended first */ } });
      }
      if (event.type === 'status' && ['completed', 'failed', 'blocked', 'disconnected', 'canceled'].includes(agent.status)) ended.resolve({ status: agent.status, detail: agent.activity });
      if (event.type === 'status' && agent.status === 'waiting' && agent.activity.startsWith('Interrupted')) ended.resolve({ status: 'paused', detail: agent.activity });
    });
    const at = new Date().toISOString();
    const id = await engine.createAgent({ provider: o.adapter.provider, model: o.model, task: instructions(o.task), role });
    const timer = setTimeout(() => ended.resolve({ status: 'out of time', detail: '' }), LIMIT);
    const end = await ended.promise;
    clearTimeout(timer);
    const seconds = Math.round((Date.now() - opened) / 1000);
    // The provider, not the work, went wrong. Such a run says nothing about either arm.
    if (['failed', 'disconnected'].includes(end.status)) throw new Error(`The agent could not work: ${end.detail}`);
    if (end.status === 'out of time') await engine.interrupt(id).catch(() => {});

    const { worktree, usage } = engine.agent(id);
    const used = engine.history(id).filter((e) => e.type === 'tool' && e.data.state === 'started').map((e) => String(e.data.summary));
    const calls = used.filter((s) => s.startsWith('orvyn: '));
    const looks = used.filter((s) => /^(Read|Grep|Glob|LS|orvyn: )/.test(s) || (s.startsWith('$ ') && allowed(s.slice(2), worktree!) && !/\b(npm|npx|node)\b/.test(s)));
    const known = new Set(execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean));
    const files = new Set(looks.filter((s) => !s.startsWith('orvyn: ')).flatMap((s) => s.split(/[\s'"]+/)).map((w) => w.replace(/^\.\//, '')).filter((w) => known.has(w)));
    const given = o.arm === 'orvyn' ? JSON.parse((db.prepare('SELECT data FROM context_packs WHERE agent = ?').get(id) as { data: string }).data).pack as { tokens: number } | null : null;
    engine.close(); // the agent must be gone before its work is judged
    const patch = await engine.changes(id);
    const judged = await grade(o.task, worktree!, repo);
    return {
      patch: patch.replaceAll(root, '.'),
      result: {
        task: o.task, arm: o.arm, repeat: o.repeat, provider: o.adapter.provider, model: o.model, effort: cheap() ? 'low' : 'default', version: o.version, start: START, at,
        passed: judged.hidden && judged.types && judged.suite, grade: judged, ended: end.status, usage, seconds,
        steps: used.length, looks: looks.length, files: files.size, graphCalls: calls.length, graphTools: calls.map((s) => s.slice('orvyn: '.length)),
        indexSeconds, packTokens: given?.tokens ?? 0, declined,
      },
    };
  } finally {
    engine.close(); await graph.close(); server.closeAllConnections(); server.close(); db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values: v } = parseArgs({ options: { provider: { type: 'string' }, model: { type: 'string' }, repeats: { type: 'string', default: '3' }, task: { type: 'string' }, 'stop-at': { type: 'string', default: '80' }, out: { type: 'string', default: join(import.meta.dirname, 'results') } } });
  if ((v.provider !== 'claude' && v.provider !== 'codex') || !v.model) throw new Error('Say --provider claude or codex, and --model.');
  const adapter = { claude, codex }[v.provider];
  const info = await adapter.check();
  if (info.problem) throw new Error(info.problem);
  if (!info.models.some((m) => m.id === v.model)) throw new Error(`Choose a model from: ${info.models.map((m) => m.id).join(', ')}`);
  mkdirSync(v.out, { recursive: true });
  for (let repeat = 1; repeat <= Number(v.repeats); repeat++) for (const [i, task] of tasks.entries()) {
    if (v.task && task !== v.task) continue;
    // The arms take turns going first, so neither always meets a warm cache or a busy hour.
    for (const arm of (repeat + i) % 2 ? ['plain', 'orvyn'] as const : ['orvyn', 'plain'] as const) {
      const file = join(v.out, `${v.provider}-${v.model.replace(/[^\w.-]/g, '-')}-${task}-${arm}-${repeat}`);
      if (existsSync(`${file}.json`)) continue;
      const full = (await adapter.limits()).limits.find((l) => (l.used ?? 0) >= Number(v['stop-at']));
      if (full) { console.log(`Stopped: ${full.used}% of the limit "${full.name}" is used. Run this again later to go on.`); process.exit(0); }
      const { result, patch } = await runOne({ task, arm, repeat, adapter, model: v.model, version: info.version });
      writeFileSync(`${file}.patch`, patch);
      writeFileSync(`${file}.json`, `${JSON.stringify(result, null, 2)}\n`);
      console.log(`${task}, ${arm}, ${repeat}: ${result.passed ? 'passed' : 'FAILED'}, ${result.usage?.input ?? '?'} tokens in, ${result.seconds} s, ${result.looks} looks`);
    }
  }
}
