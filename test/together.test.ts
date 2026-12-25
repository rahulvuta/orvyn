import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { hiddenTests, ownTests, pairs, prepare, solve } from '../bench/pairs.ts';
import { runPair } from '../bench/together.ts';
import type { Adapter } from '../src/server/adapters/adapter.ts';
import { git } from '../spikes/shared.ts';

before(() => { delete process.env.NODE_TEST_CONTEXT; }); // else a node --test inside this one always passes

/** The one clash that the tests an agent would write for its own code do not notice. */
const SILENT = ['rename'];

test('each pair is fair: right alone, merged by Git, wrong together only if it says so, and can be solved', { concurrency: 4 }, async (t) => {
  await Promise.all(pairs.map(({ id, clash }) => t.test(id, async () => {
    const { root, repo } = prepare();
    const branch = (name: string, from: string, ...sides: ('a' | 'b' | 'both')[]) => {
      git(repo, 'checkout', '-q', '-b', name, from);
      for (const s of sides) solve(id, s, repo);
      git(repo, 'add', '-A'); git(repo, 'commit', '-qm', name);
      return git(repo, 'rev-parse', 'HEAD').trim();
    };
    const main = git(repo, 'rev-parse', 'main').trim(), a = branch('a', 'main', 'a'), b = branch('b', 'main', 'b');
    git(repo, 'checkout', '-q', '-b', 'merged', 'a');
    git(repo, 'merge', '-q', '-m', 'merged', 'b'); // throws on a conflict
    const merged = git(repo, 'rev-parse', 'HEAD').trim();
    assert.deepEqual([await hiddenTests(repo, main, id, ['a']), await hiddenTests(repo, main, id, ['b'])], [false, false], 'nothing is there before the work');
    assert.deepEqual([await ownTests(repo, a), await hiddenTests(repo, a, id, ['a'])], [true, true], 'a alone is right');
    assert.deepEqual([await ownTests(repo, b), await hiddenTests(repo, b, id, ['b'])], [true, true], 'b alone is right');
    assert.equal(await hiddenTests(repo, merged, id, ['a', 'b']), !clash, 'together');
    assert.equal(await ownTests(repo, merged), !clash || SILENT.includes(id), 'what npm test says of the two together');
    if (clash) {
      const both = branch('both', 'merged', 'both');
      assert.deepEqual([await ownTests(repo, both), await hiddenTests(repo, both, id, ['a', 'b'])], [true, true], 'code that fits both exists');
    }
    rmSync(root, { recursive: true, force: true });
  })));
});

type Heeds = boolean | 'unchanged';
/** Two agents that write our own solutions. With Orvyn they hand in, and `heeds` says whether one adapts once its change is blocked or sent back, or hands in the same again. With `notes` both also write the same new file, so Git finds a conflict. */
function scripted(id: string, heeds: Heeds = true, notes = false): Adapter {
  const { a, b } = pairs.find((p) => p.id === id)!;
  const no = async () => { throw new Error('not here'); };
  return {
    provider: 'claude', check: no, limits: no, ask: no,
    open: async (o) => {
      let side: 'a' | 'b';
      o.onEvent({ type: 'session', id: o.cwd });
      const submit = async () => {
        const client = new Client({ name: 'test', version: '0' });
        await client.connect(new StreamableHTTPClientTransport(new URL(o.mcp!.url), { requestInit: { headers: { Authorization: `Bearer ${o.mcp!.token}` } } }));
        await client.callTool({ name: 'submit_change', arguments: { summary: side } });
        await client.close();
      };
      const work = async (text: string) => {
        const first = !side;
        side ??= text.split('\n').includes(a) ? 'a' : 'b'; // the note about the other agent may hold its task within a line
        assert.ok(!first || text.split('\n').includes(side === 'a' ? a : b));
        const blocked = /(is blocked and|Your change) did not land/.test(text);
        if (first) { if (side === 'b') await new Promise((r) => setTimeout(r, 1000)); solve(id, side, o.cwd); }
        if (blocked && heeds === true) solve(id, 'both', o.cwd);
        if (notes && (first || /conflict markers: notes\.md/.test(text))) writeFileSync(join(o.cwd, 'notes.md'), first ? side : 'a and b');
        if (o.mcp && (first || blocked && heeds)) await submit();
        o.onEvent({ type: 'usage', usage: { input: 10, cached: 4, output: 1 } });
        o.onEvent({ type: 'turn_ended', outcome: 'completed' });
      };
      return { send: async (text) => { setImmediate(() => void work(text)); }, interrupt: async () => {}, close: () => {} };
    },
  };
}
const run = (arm: 'apart' | 'orvyn', id: string, heeds?: Heeds, notes?: boolean) => runPair(arm, { pair: pairs.find((p) => p.id === id)!, adapter: scripted(id, heeds, notes), model: 'm', quiet: 3000 });

test('apart, Git alone lands what is broken, and tests stop it only if they notice', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('cents', async () => {
      const r = await run('apart', 'cents');
      assert.deepEqual(r.outcomes, { git: { is: 'broken', why: 'its own tests and the hidden ones fail' }, tests: { is: 'stopped', why: 'npm test fails after merging Claude 2' }, back: { is: 'works', why: '' } });
      assert.deepEqual([r.alone, r.usage, r.declined], [{ a: true, b: true }, { input: 20, cached: 8, output: 2 }, []]);
      assert.deepEqual([r.back!.sent, r.back!.usage], [1, { input: 30, cached: 12, output: 3 }], 'the turn that fixes it counts for this way only');
      assert.ok(r.back!.seconds >= r.seconds);
      assert.match(r.patch, /shipping\.ts/);
      assert.notEqual(r.backPatch, r.patch);
    }),
    t.test('ignored', async () => { const r = await run('apart', 'cents', false); assert.deepEqual([r.outcomes.back, r.back!.sent], [{ is: 'stopped', why: 'npm test fails after merging Claude 2' }, 2], 'it goes back twice, and then a person has to look'); }),
    t.test('rename', async () => { const { outcomes: { git, tests, back }, back: { sent } = {} } = await run('apart', 'rename'); assert.deepEqual([git, tests, back], Array(3).fill({ is: 'broken', why: 'its own tests pass, the hidden ones fail' })); assert.equal(sent, 0); }),
    t.test('conflict', async () => { const r = await run('apart', 'quantity', true, true); assert.deepEqual([r.outcomes.git, r.outcomes.back, r.back!.sent], [{ is: 'stopped', why: 'Git conflict in notes.md' }, { is: 'works', why: '' }, 1]); assert.match(r.backPatch!, /\+a and b/); }),
    t.test('quantity', async () => { const r = await run('apart', 'quantity'), { git, tests, back } = r.outcomes; assert.deepEqual([git!.is, tests!.is, back!.is], ['works', 'works', 'works']); assert.deepEqual([r.back!.sent, r.back!.usage, r.backPatch], [0, r.usage, undefined]); }),
  ]);
});

test('with Orvyn a blocked change counts as solved only once it is fixed and lands', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('fixed', async () => { const r = await run('orvyn', 'cents'); assert.deepEqual([r.outcomes, r.orvyn!.blocked], [{ orvyn: { is: 'works', why: '' } }, 1]); }),
    t.test('left', async () => { const r = await run('orvyn', 'cents', false); assert.equal(r.outcomes.orvyn!.is, 'stopped'); assert.match(r.outcomes.orvyn!.why, /^#2 is blocked: Passes by itself, fails with the landed code/); }),
    t.test('silent', async () => { const r = await run('orvyn', 'rename'); assert.deepEqual([r.outcomes.orvyn!.is, r.orvyn!.blocked], ['works', 1], 'no test sees it, so only the code graph can send it back'); }),
    t.test('unmoved', async () => { const r = await run('orvyn', 'rename', 'unchanged'); assert.deepEqual([r.outcomes.orvyn!.is, r.orvyn!.blocked], ['broken', 1], 'Orvyn is not given credit it did not earn'); }),
    t.test('calm', async () => { const r = await run('orvyn', 'quantity'); assert.deepEqual([r.outcomes.orvyn!.is, r.orvyn!.blocked, r.orvyn!.warned], ['works', 0, null]); }),
  ]);
});
