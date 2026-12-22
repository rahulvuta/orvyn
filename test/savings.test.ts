import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BENCHMARK, ENOUGH, savings, type Benchmark, type Evidence } from '../src/shared/savings.ts';
import { setup } from './service.ts';

const none: Evidence = { agents: 0, given: 0, packTokens: 0, finished: [], files: 0, unopened: 0, graphCalls: 0, blocked: 0, readers: 0 };
const median = (input: number, fresh: number) => ({ input, fresh, output: 1, seconds: 1, looks: 1, files: 1 });
const bench = (...tasks: [plain: [number, number], orvyn: [number, number]][]): Benchmark[] => [{ kind: 'k', provider: 'claude', model: 'haiku', runs: { plain: 3, orvyn: 3 }, passed: { plain: 3, orvyn: 2 }, tasks: Object.fromEntries(tasks.map(([p, o], i) => [i, { plain: median(...p), orvyn: median(...o) }])) }];
const agents = (n: number) => ({ ...none, agents: n, given: n, finished: Array.from({ length: n }, () => ({ input: 1000, cached: 800 })) });

test('the numbers behind the estimate are those of bench/RESULTS.md', () => {
  const text = readFileSync(join(import.meta.dirname, '../bench/RESULTS.md'), 'utf8');
  const number = (s: string) => Number(s.replaceAll(',', ''));
  const written = text.split(/^## /m).filter((part) => part.includes('### By task')).map((part) => {
    const rows = (from: string, to: string) => part.split(from)[1].split(to)[0].split('\n').filter((l) => /\| (Plain agent|With Orvyn context) \|/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
    return { kind: part.split('\n')[0], passed: rows('one run.', '###').map((r) => r[1]), tasks: rows('### By task', '### Every run').map(([task, arm, , ...n]) => [task, arm, ...n.map(number)]) };
  });
  assert.deepEqual(BENCHMARK.map((b) => ({
    kind: b.kind, passed: [`${b.passed.plain} of ${b.runs.plain}`, `${b.passed.orvyn} of ${b.runs.orvyn}`],
    tasks: Object.entries(b.tasks).flatMap(([task, t]) => ([['Plain agent', t.plain], ['With Orvyn context', t.orvyn]] as const).map(([arm, m]) => [task, arm, ...[m.input, m.fresh, m.output, m.seconds, m.looks, m.files].map(Math.round)])),
  })), written, 'run npm run bench:report');
});

test('the estimate is a range from the worst task to the best, and only with enough finished agents', () => {
  const b = bench([[100, 40], [80, 30]], [[100, 40], [50, 20]]);
  const s = savings(agents(ENOUGH), b);
  // 5,000 read after saving 20% would have been 6,250, after saving 50% it would have been 10,000.
  assert.deepEqual([s.problem, s.read, s.tokens!.map(Math.round)], ['', 5000, [1250, 5000]]);
  // 1,000 of them were not from the cache, where the tasks saved 25% and 50%.
  assert.deepEqual([s.fresh.read, s.fresh.saved!.map(Math.round)], [1000, [333, 1000]]);
  assert.deepEqual(s.source, { runs: 6, models: 'Claude Haiku', passed: { plain: '3 of 3', orvyn: '2 of 3' } });
  assert.equal(s.time.share, null, 'the seconds of the benchmark are not to be trusted');

  const few = savings(agents(ENOUGH - 1), b);
  assert.deepEqual([few.tokens, few.fresh.saved], [null, null]);
  assert.match(few.problem, /^Not enough data yet: 4 of the 5 finished agents/);
  assert.match(savings(none, b).problem, /^Not enough data yet: 0 of the 5/);
});

test('a benchmark in which a task saved nothing gives no estimate', () => {
  for (const b of [bench([[100, 40], [50, 20]], [[100, 40], [101, 20]]), []]) {
    const s = savings(agents(9), b);
    assert.deepEqual([s.tokens, s.share], [null, null]);
    assert.match(s.problem, /no steady saving/);
  }
  const s = savings(agents(9), bench([[100, 40], [50, 41]]));
  assert.deepEqual([s.tokens!.map(Math.round), s.fresh.saved], [[9000, 9000], null]);
});

test('the evidence counts only finished writers with context and reported tokens', async () => {
  const t = await setup();
  const get = async () => await (await fetch(`http://127.0.0.1:${t.port()}/api/usage/savings`, { headers: { cookie: `orvyn_${t.port()}=k` } })).json() as Evidence;
  assert.deepEqual(await get(), none);

  const [full, silent, without, busy, reader] = [await t.add('claude'), await t.add('codex'), await t.add('claude'), await t.add('claude'), await t.add('codex', 'reviewer')];
  const item = (file: string, text = `[${file}:1] Why\ncode`, kind = 'file') => ({ kind, name: file, file, line: 1, endLine: 2, reason: '', text, tokens: 1 });
  const pack = (id: string, items: object[] | null) => t.db.prepare('INSERT OR REPLACE INTO context_packs VALUES (?, ?)').run(id, JSON.stringify({ pack: items && { revision: 'r', budget: 4000, tokens: 100, items, left: 0, text: '' }, problem: '' }));
  // Four files with code in them. A title without code, the project's rules and a note are no files it was given.
  pack(full, [item('src/a.ts'), item('src/b.ts'), item('src/b.ts'), item('c.ts'), item('d.ts'), item('title.ts', '[title.ts:1] Why'), item('CLAUDE.md', undefined, 'rule'), item('e.ts', undefined, 'note')]);
  for (const id of [silent, busy, reader]) pack(id, [item('z.ts')]);
  pack(without, null);
  t.db.prepare('DELETE FROM context_packs WHERE agent = ?').run(without); // as in a database from before context existed

  const use = (id: string, ...calls: string[]) => calls.forEach((summary, n) => { for (const state of ['started', 'ok'] as const) t.session(id).o.onEvent({ type: 'tool', id: `${id}${n}`, summary, state }); });
  use(full, `Read ${t.engine.agent(full).worktree}/src/a.ts`, "$ sed -n '1,9p' c.ts", 'orvyn: query_graph', 'orvyn: send_message');
  use(busy, 'orvyn: check_change');
  for (const id of [full, without, busy, reader]) t.session(id).o.onEvent({ type: 'usage', usage: { input: 1000, cached: 700, output: 5 } });
  // Set directly: a real end of turn without a submitted change makes Orvyn wake the agent again.
  t.db.prepare("UPDATE agents SET status = 'completed' WHERE id <> ?").run(busy);
  const change = Number(t.db.prepare("INSERT INTO changes (agent, summary, base, head) VALUES (?, 'x', 'b', 'h')").run(full).lastInsertRowid);
  for (const detail of ['first', 'again']) t.engine.setChange(change, { state: 'blocked' }, detail);

  assert.deepEqual(await get(), { agents: 5, given: 4, packTokens: 400, finished: [{ input: 1000, cached: 700 }], files: 6, unopened: 4, graphCalls: 2, blocked: 1, readers: 1000 });

  t.db.prepare("UPDATE agents SET fork_source = 'x' WHERE id = ?").run(full);
  assert.deepEqual((await get()).finished, [], 'a fork read another history too');
});
