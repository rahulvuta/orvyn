// Two real agents work on the shop at the same time, once apart and once with Orvyn. Each run saves a file in bench/together, so it can stop and go on later.
//   ORVYN_CHEAP=1 node bench/together.ts --provider claude --model haiku [--repeats 1] [--pair id] [--stop-at 80] [--out folder]
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { cheap, type Adapter } from '../src/server/adapters/adapter.ts';
import { claude } from '../src/server/adapters/claude.ts';
import { codex } from '../src/server/adapters/codex.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { Roles } from '../src/server/roles.ts';
import { start } from '../src/server/start.ts';
import { combine, commitAll, diffText, target } from '../src/server/worktrees.ts';
import type { LiveMessage, Provider, Usage } from '../src/shared/types.ts';
import { allowed } from './guard.ts';
import { CHECK, hiddenTests, ownTests, pairs, prepare, runOn, type Pair } from './pairs.ts';

export type Way = 'git' | 'tests' | 'back' | 'orvyn';
/** `works`: all of it landed and is right. `broken`: all of it landed, nothing objected, and it is wrong. `stopped`: not all of it landed, so somebody has to look. */
export type Outcome = { is: 'works' | 'broken' | 'stopped'; why: string };
export type Run = {
  pair: string; clash: boolean; arm: 'apart' | 'orvyn'; repeat: number; provider: Provider; model: string; effort: 'low' | 'default'; version: string; at: string;
  /** The same two agents answer for all ways but Orvyn: these differ only in what happens after the agents are done. */
  outcomes: Partial<Record<Way, Outcome>>;
  /** Apart only: whether each did its own task right. If not, a wrong result says nothing about working together. */
  alone?: { a: boolean; b: boolean };
  /** Apart only: how often a failure went back to an agent, and what that way took in all, the work before it included. */
  back?: { sent: number } & Pick<Run, 'usage' | 'seconds' | 'declined'>;
  /** With Orvyn only. When a preview first failed and how many of the two had handed in by then, changes the merge line blocked, and messages between the agents. */
  orvyn?: { warned: { seconds: number; handedIn: number } | null; blocked: number; messages: number };
  usage: Usage; seconds: number; declined: string[];
};

const LIMIT = 15 * 60_000;
/** Generous, and the same for both, so that it only stops an agent that runs away. */
const BUDGET = 250_000;
/** How often a failure goes back to its agent: as often as Orvyn does it by itself. */
const ROUNDS = 2;
/** It has to say that the edit is fine and only the command is not, or an agent that edits files with a command gives up on its task. */
const NOTE = 'Nobody is here to approve commands, so only those that read files in your worktree and npm test can run. That is no objection to what you wanted to do: change files with your edit tools and go on with your task.';

const freePort = async () => {
  const probe = http.createServer();
  await new Promise<void>((ok) => probe.listen(0, '127.0.0.1', ok));
  const { port } = probe.address() as AddressInfo;
  await new Promise((ok) => probe.close(ok));
  return port;
};

/** Answers approvals, and writes down what happens and when. */
function watch(engine: Engine) {
  const began = Date.now(), declined: string[] = [], lines: string[] = [];
  let last = began;
  const at = () => Math.round((Date.now() - began) / 1000);
  engine.subscribe((m) => {
    if (m.kind !== 'event') return;
    last = Date.now();
    const { event: { type, data }, agent, approval } = m;
    const what = type === 'tool' ? (data.state === 'started' ? '' : `${data.state}: ${data.summary}${data.state === 'failed' ? `\n${data.output}` : ''}`) : type === 'text' || type === 'user' ? data.text : type === 'message' ? `to ${data.to}: ${data.text}` : JSON.stringify(data);
    if (what) lines.push(`${at()}s ${agent.name} ${type} ${what}`);
    if (approval?.state !== 'pending' || data.state !== 'pending') return;
    const allow = approval.kind === 'command' && allowed(approval.action, agent.worktree!);
    if (!allow) declined.push(approval.action.replaceAll(agent.worktree!, '.').slice(0, 300));
    setImmediate(() => { try { engine.decide(approval.id, { allow, note: allow ? undefined : NOTE }); } catch { /* the turn ended first */ } });
  });
  return { declined, lines, at, get last() { return last; }, get seconds() { return Math.round((last - began) / 1000); } };
}

/** Waits until no agent works, no change is in the line, and nothing happened for a while. False if that takes too long. */
async function rest(engine: Engine, seen: { last: number }, quiet: number) {
  for (const until = Date.now() + LIMIT; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, 100));
    const { agents, changes } = await engine.state();
    const busy = agents.some((a) => engine.working(a.id) || a.status === 'queued') || changes.some((c) => ['submitted', 'validating', 'awaiting'].includes(c.state));
    if (!busy && Date.now() - seen.last > quiet) return true;
  }
  return false;
}

/** The provider, not the work, went wrong. Such a run says nothing about any way of working. */
const provided = (engine: Engine) => { for (const a of engine.agents()) if (['failed', 'disconnected'].includes(a.status)) throw new Error(`${a.name} could not work: ${a.activity}`); };
const total = (engine: Engine): Usage => engine.agents().reduce((sum, { usage }) => ({ input: sum.input + (usage?.input ?? 0), cached: sum.cached + (usage?.cached ?? 0), output: sum.output + (usage?.output ?? 0) }), { input: 0, cached: 0, output: 0 });
const verdict = async (repo: string, commit: string, pair: Pair): Promise<Outcome> => {
  const own = await ownTests(repo, commit), hidden = await hiddenTests(repo, commit, pair.id, ['a', 'b']);
  return hidden && own ? { is: 'works', why: '' } : { is: 'broken', why: hidden ? 'its own tests fail' : own ? 'its own tests pass, the hidden ones fail' : 'its own tests and the hidden ones fail' };
};

type Options = { pair: Pair; adapter: Adapter; model: string; /** How long nothing may happen before a run with Orvyn counts as over. */ quiet?: number };
type Ran = Pick<Run, 'outcomes' | 'alone' | 'back' | 'orvyn' | 'usage' | 'seconds' | 'declined'> & { patch: string; /** What landed after a failure went back. */ backPatch?: string; log: string };

/** Each agent only knows its own task. What they made is merged afterwards, in the order in which they finished. */
async function apart({ pair, adapter, model }: Options): Promise<Ran> {
  const { root, repo } = prepare();
  const db = openDb(join(root, 'orvyn.db'));
  const engine = new Engine({ db, home: join(root, 'home'), adapters: { claude: adapter, codex: adapter } });
  try {
    // The words of Orvyn's own Worker role, so that only what Orvyn does makes the difference.
    const { instructions } = new Roles(db, { all: [], writing: [] }).current('worker');
    engine.equip = () => ({ instructions });
    await engine.openProject(repo, '', CHECK);
    const seen = watch(engine), finished: string[] = [];
    engine.subscribe((m) => {
      if (m.kind !== 'event' || m.event.type !== 'status' || m.agent.status !== 'completed') return;
      const before = finished.indexOf(m.agent.id);
      if (before >= 0) finished.splice(before, 1);
      finished.push(m.agent.id);
    });
    const ids: string[] = [];
    for (const task of [pair.a, pair.b]) ids.push(await engine.createAgent({ provider: adapter.provider, model, task, budget: BUDGET }));
    await rest(engine, seen, 0);
    provided(engine);
    // As it stands now: work that is sent back later must not change how the other ways are judged.
    const usage = total(engine), { seconds } = seen, declined = [...seen.declined], order = [...finished];
    const base = (await target(repo)).commit, heads = new Map<string, string>();
    for (const id of ids) heads.set(id, await commitAll(engine.agent(id).worktree!, engine.agent(id).task));
    const unfinished = ids.map((id) => engine.agent(id)).find((a) => a.status !== 'completed' || heads.get(a.id) === base);
    /** What a short script on a test server could do: merge, test, and give the agent whose work fails the landed code and the output. */
    const sendBack = async () => {
      let landed = base, sent = 0;
      const rounds = new Map<string, number>(), line = [...order];
      const end = (stopped?: string) => ({ stopped, landed, sent, usage: total(engine), seconds: sent ? seen.at() : seconds, declined: [...seen.declined] });
      if (unfinished) return end(`${unfinished.name} did not finish`);
      for (let id = line.shift(); id; id = line.shift()) {
        const { name } = engine.agent(id), before = rounds.get(id) ?? 0;
        if (before) {
          await rest(engine, seen, 0);
          provided(engine);
          if (engine.agent(id).status !== 'completed') return end(`${name} did not finish`);
        }
        const { commit, conflicts } = await combine(repo, landed, before ? await commitAll(engine.agent(id).worktree!, engine.agent(id).task) : heads.get(id)!);
        const result = commit ? (await runOn(repo, commit, () => [CHECK]))[0] : null;
        if (commit && result!.code === 0) { landed = commit; continue; }
        const why = commit ? `${CHECK} fails after merging ${name}` : `Git conflict in ${conflicts.join(', ')}`;
        if (before === ROUNDS) return end(why);
        rounds.set(id, before + 1); sent++; line.push(id);
        seen.lines.push(`${seen.at()}s ${why}. Sent back.`);
        // Orvyn's own words where they say the same, so that the wording makes no difference.
        engine.tell(id, `Your change did not land.\n\nThe landed code is merged into your worktree, so you can see and test both together.\n\n${commit
          ? `\`${CHECK}\` fails with exit code ${result!.code}. The end of its output:\n\n${result!.output.slice(-6000)}`
          : `Git could not merge these files, which now contain conflict markers: ${conflicts.join(', ')}. Resolve every marker and keep the intent of both sides.`}\n\nFix the cause in your worktree. Do not weaken or delete tests to make them pass. Then say what you changed.`, landed);
      }
      return end();
    };
    const after = await sendBack();
    engine.close(); // the agents must be gone before their work is judged

    const land = async (tested: boolean): Promise<Outcome & { commit: string }> => {
      let landed = base;
      if (unfinished) return { is: 'stopped', why: `${unfinished.name} did not finish`, commit: landed };
      for (const id of order) {
        const { commit, conflicts } = await combine(repo, landed, heads.get(id)!);
        if (!commit) return { is: 'stopped', why: `Git conflict in ${conflicts.join(', ')}`, commit: landed };
        if (tested && !await ownTests(repo, commit)) return { is: 'stopped', why: `npm test fails after merging ${engine.agent(id).name}`, commit: landed };
        landed = commit;
      }
      return { ...await verdict(repo, landed, pair), commit: landed };
    };
    const { commit, ...git } = await land(false), { commit: _, ...tests } = await land(true);
    const back: Outcome = after.stopped ? { is: 'stopped', why: after.stopped } : await verdict(repo, after.landed, pair);
    const right = async (id: string, side: 'a' | 'b') => await ownTests(repo, heads.get(id)!) && await hiddenTests(repo, heads.get(id)!, pair.id, [side]);
    return { outcomes: { git, tests, back }, alone: { a: await right(ids[0], 'a'), b: await right(ids[1], 'b') }, back: { sent: after.sent, usage: after.usage, seconds: after.seconds, declined: after.declined }, usage, seconds, declined, patch: await diffText(repo, [`${base}..${commit}`]), backPatch: after.sent ? await diffText(repo, [`${base}..${after.landed}`]) : undefined, log: tidy(seen.lines, root) };
  } finally { engine.close(); db.close(); rmSync(root, { recursive: true, force: true }); }
}

/** The app itself, as `npm start` runs it. The user of this run does one thing: land what passed, at once. */
async function withOrvyn({ pair, adapter, model, quiet = 20_000 }: Options): Promise<Ran> {
  const { root, repo } = prepare(), port = await freePort();
  const off = async () => { throw new Error('Not part of this run'); };
  const other: Adapter = { provider: adapter.provider === 'claude' ? 'codex' : 'claude', check: off, limits: off, open: off, ask: off };
  const { engine, team, server, link, close } = start({ home: join(root, 'home'), port, adapters: { [adapter.provider]: adapter, [other.provider]: other } as Record<Provider, Adapter> });
  try {
    await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
    await team.reviews.routes('POST', ['reviewer'], { role: null }); // a third agent that reads all the code would not be fair
    await engine.openProject(repo, '', CHECK);
    const base = (await target(repo)).commit;
    const seen = watch(engine), key = new URL(link).searchParams.get('key')!;
    const told: NonNullable<Run['orvyn']> = { warned: null, blocked: 0, messages: 0 };
    const land = async (id: number) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/changes/${id}/land`, { method: 'POST', headers: { Cookie: `orvyn_${port}=${key}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' }, body: '{}' });
      if (!r.ok) seen.lines.push(`${seen.at()}s #${id} did not land: ${await r.text()}`);
    };
    engine.subscribe((m: LiveMessage) => {
      if (m.kind === 'previews' && !told.warned) {
        const bad = m.previews.find((p) => p.state === 'breaks' || p.state === 'conflicts');
        if (bad) { told.warned = { seconds: seen.at(), handedIn: engine.agents().filter((a) => engine.lastChange(a.id)).length }; seen.lines.push(`${seen.at()}s Orvyn preview ${bad.state} ${bad.names.join(', ')}`); }
      }
      if (m.kind !== 'event') return;
      if (m.event.type === 'message') told.messages++;
      if (m.event.type !== 'change') return;
      if (m.event.data.state === 'blocked') told.blocked++;
      if (m.event.data.state === 'awaiting') void land(m.event.data.id as number);
    });
    const role = team.roles.current('worker');
    for (const task of [pair.a, pair.b]) await engine.createAgent({ provider: adapter.provider, model, task, role, budget: BUDGET });
    const late = !await rest(engine, seen, quiet);
    provided(engine);
    const usage = total(engine), { seconds, declined } = seen, landed = (await target(repo)).commit;
    const open = engine.agents().map((a) => ({ a, last: engine.lastChange(a.id) })).find(({ last }) => last?.state !== 'landed');
    const orvyn: Outcome = open || late ? { is: 'stopped', why: late ? 'out of time' : open!.last ? `#${open!.last.id} is ${open!.last.state}: ${open!.last.detail}` : `${open!.a.name} handed in nothing` } : await verdict(repo, landed, pair);
    return { outcomes: { orvyn }, orvyn: told, usage, seconds, declined, patch: await diffText(repo, [`${base}..${landed}`]), log: tidy(seen.lines, root) };
  } finally { server.closeAllConnections(); server.close(); await close(); rmSync(root, { recursive: true, force: true }); }
}

/** Without the folders of this computer. */
const tidy = (lines: string[], root: string) => `${lines.join('\n').replaceAll(root, '.').replaceAll(realpathSync(tmpdir()), '/tmp').replaceAll(tmpdir(), '/tmp').replaceAll(homedir(), '~')}\n`;

export const runPair = (arm: Run['arm'], o: Options) => (arm === 'apart' ? apart(o) : withOrvyn(o));

if (import.meta.main) {
  const { values: v } = parseArgs({ options: { provider: { type: 'string' }, model: { type: 'string' }, repeats: { type: 'string', default: '1' }, pair: { type: 'string' }, 'stop-at': { type: 'string', default: '80' }, out: { type: 'string', default: join(import.meta.dirname, 'together') } } });
  if ((v.provider !== 'claude' && v.provider !== 'codex') || !v.model) throw new Error('Say --provider claude or codex, and --model.');
  if (v.pair && !pairs.some((p) => p.id === v.pair)) throw new Error(`Choose a pair from: ${pairs.map((p) => p.id).join(', ')}`);
  const adapter = { claude, codex }[v.provider];
  const info = await adapter.check();
  if (info.problem) throw new Error(info.problem);
  if (!info.models.some((m) => m.id === v.model)) throw new Error(`Choose a model from: ${info.models.map((m) => m.id).join(', ')}`);
  mkdirSync(v.out, { recursive: true });
  for (let repeat = 1; repeat <= Number(v.repeats); repeat++) for (const [i, pair] of pairs.entries()) {
    if (v.pair && pair.id !== v.pair) continue;
    // They take turns going first, so neither always meets a warm cache or a busy hour.
    for (const arm of (repeat + i) % 2 ? ['apart', 'orvyn'] as const : ['orvyn', 'apart'] as const) {
      const file = join(v.out, `${v.provider}-${v.model.replace(/[^\w.-]/g, '-')}-${pair.id}-${arm}-${repeat}`);
      if (existsSync(`${file}.json`)) continue;
      const full = (await adapter.limits()).limits.find((l) => (l.used ?? 0) >= Number(v['stop-at']));
      if (full) { console.log(`Stopped: ${full.used}% of the limit "${full.name}" is used. Run this again later to go on.`); process.exit(0); }
      const at = new Date().toISOString(), { patch, backPatch, log, ...ran } = await runPair(arm, { pair, adapter, model: v.model });
      const run: Run = { pair: pair.id, clash: pair.clash, arm, repeat, provider: v.provider, model: v.model, effort: cheap() ? 'low' : 'default', version: info.version, at, ...ran };
      writeFileSync(`${file}.patch`, patch);
      if (backPatch !== undefined) writeFileSync(`${file}-sent-back.patch`, backPatch);
      writeFileSync(`${file}.txt`, log);
      writeFileSync(`${file}.json`, `${JSON.stringify(run, null, 2)}\n`);
      console.log(`${pair.id}, ${repeat}: ${Object.entries(ran.outcomes).map(([way, o]) => `${way} ${o.is}${o.why && ` (${o.why})`}`).join('; ')}; ${ran.usage.input - ran.usage.cached} new tokens in, ${ran.usage.output} out, ${ran.seconds} s`);
    }
  }
  process.exit(0);
}
