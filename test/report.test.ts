import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../spikes/shared.ts';
import { setup, until } from './service.ts';
import { hide } from '../src/server/report.ts';

/** The variable would make the nested `node --test` report to this one. */
const CHECK = 'env -u NODE_TEST_CONTEXT npm test';
const PRICE = 'a $20 cart pays for shipping';

type Service = Awaited<ReturnType<typeof setup>>;

const get = (t: Service, id: number | string, cookie = `orvyn_${t.port()}=k`) => fetch(`http://127.0.0.1:${t.port()}/api/changes/${id}/report`, { headers: { cookie } });
const report = async (t: Service, id: number) => {
  const r = await get(t, id);
  assert.equal(r.status, 200, await r.clone().text());
  return r.text();
};
/** What a reader sees. */
const read = (html: string) => html.slice(html.indexOf('<body>')).replace(/<[^>]*>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1');
/** One part of the page, from its heading to the next. */
const part = (html: string, heading: string) => {
  const from = html.indexOf(`<h2>${heading}</h2>`);
  assert.ok(from > 0, heading);
  return read(`<body>${html.slice(from, html.indexOf('</section>', from))}`);
};
const headline = (html: string) => read(`<body>${/<h1>([^]*?)<\/h1>/.exec(html)![1]}`).trim();
const change = async (t: Service, id: number, state: string) => until(`change ${id} ${state}, it is ${JSON.stringify(t.engine.change(id))}`, () => t.engine.change(id).state === state);
const harmless = (html: string) => {
  assert.doesNotMatch(html, /<(script|link|img|iframe|object|embed|base|form)\b/i);
  assert.doesNotMatch(html, /<[^>]*\s(src|href|srcset|action|on\w+)=/i);
  assert.doesNotMatch(html, /url\((?!data:font|#)|@import/);
  assert.equal(html.match(/<\/style/gi)!.length, 1);
};

test('the demo pair: a report of the blocked change says what broke and, once it landed, how it was fixed', async () => {
  const t = await setup({ check: CHECK, shop: true, impact: true, collide: 20 });
  const a = await t.add('claude'), b = await t.add('codex');
  const dir = (id: string) => t.engine.agent(id).worktree!;
  const patch = (id: string, name: string) => { git(dir(id), 'apply', join(import.meta.dirname, `../demo/patches/${name}.patch`)); t.session(id).o.onEvent({ type: 'tool', id: name, summary: 'Edit', state: 'ok' }); };
  patch(a, 'cents'); patch(b, 'shipping');
  await until('the overlap', () => t.engine.overlaps().some((o) => o.how === 'uses'));
  const stated = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { cartTotal } from '../src/cart.ts';\ntest('returns dollars', () => assert.equal(cartTotal([{ productId: 'mug', quantity: 1 }]), 12.5));\n";
  assert.ok((await t.call(b, 'state_assumption', { about: 'cartTotal', path: 'test/dollars.test.ts', test: stated })).ok);
  await until('the broken assumption', () => t.engine.assumptions()[0]?.state === 'broken');
  t.db.prepare("INSERT INTO assumptions VALUES (?, ?, 'src/old.ts#gone', 'h', 'gone', 'test/old.test.ts', 'from long ago', 1, '', '{\"state\":\"holds\",\"names\":[],\"why\":\"\"}', '', 0, 0)").run(b, a);

  const first = await t.engine.submitChange(a, 'Make cartTotal() return whole cents');
  await change(t, first.id, 'awaiting');
  const refused = await get(t, first.id);
  assert.deepEqual([refused.status, await refused.json()], [400, { error: 'There is no report for this change. Neither Git nor the tests ever blocked it.' }]);
  assert.deepEqual(await (await get(t, 999)).json(), { error: 'That change does not exist.' });
  await t.queue.land(first.id);
  const second = await t.engine.submitChange(b, 'Add shipping, free from $50');
  await change(t, second.id, 'blocked');
  assert.equal((await get(t, second.id, '')).status, 401);
  const named = '#2 “Add shipping, free from $50” broke when combined with #1 “Make cartTotal() return whole cents”';
  const open = await report(t, second.id);
  assert.equal(headline(open), named);
  assert.match(read(open), /Orvyn’s verdict: Passes by itself, fails with the landed code\. It has not landed\./);
  assert.doesNotMatch(open, /<h2>The fix|the agents are recorded/);

  // The agent gets the landed code, fixes and hands in again.
  t.finish(b);
  await t.heard(b, 2);
  patch(b, 'fix');
  const third = await t.engine.submitChange(b, 'Free shipping from $50, with the total in cents');
  assert.equal(t.engine.change(second.id).state, 'replaced');
  const offered = async () => ((await t.queue.routes('GET', ['changes', String(third.id)], {})) as { reports: object }).reports;
  assert.deepEqual(await offered(), { own: false, earlier: second.id });
  await change(t, third.id, 'awaiting');
  await t.queue.land(third.id);
  assert.deepEqual(await offered(), { own: false, earlier: second.id });
  assert.equal((await get(t, third.id)).status, 400);

  t.engine.demo = true;
  const response = await get(t, second.id);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="orvyn-report-2.html"');
  const html = await response.text(), merged = git(t.repo, 'rev-parse', 'orvyn/integration').slice(0, 7);
  harmless(html);

  // 1: what broke with what, in Orvyn's words, and that it landed later.
  assert.equal(headline(html), named);
  assert.match(read(html), new RegExp(`Blocked \\w{3} \\d+, \\d{4}.*Orvyn’s verdict: Passes by itself, fails with the landed code\\. Codex 1 handed in #3 “Free shipping from \\$50, with the total in cents”, which passed and landed on`));
  assert.match(read(html), /This is Orvyn’s demo: the agents are recorded, the merging and testing are real\./);
  assert.match(read(html), new RegExp(`Fixed and landed as ${merged}`));
  // 2: both sides, and the landed code it met with the change that brought it.
  const sides = part(html, 'What each side changed');
  assert.match(sides, /The blocked change: #2 “Add shipping, free from \$50” Codex 1, Codex src\/shipping\.ts \+6 −0 1 \+ import .*return cartTotal\(lines\) >= 50 \? 0 : 5;/);
  assert.match(sides, /Landed meanwhile: #1 “Make cartTotal\(\) return whole cents” Claude 1, Claude Code.*cartTotal has a new description src\/cart\.ts:\d+ Before .*The price of everything in the cart\. export.*After .*in whole cents, so sums are exact/);
  assert.match(sides, /The blocked change uses it in shippingCost \(src\/shipping\.ts:5\)\. What uses what .*prediction/);
  // 3: what was said to be needed.
  const needed = part(html, 'What one side said it needed');
  assert.doesNotMatch(needed, /gone|long ago/);
  assert.match(needed, /Codex 1 wrote one small test to say what its code needs from cartTotal, which Claude 1 was changing\. Codex 1 expects something of cartTotal that Claude 1 changes: returns dollars\./);
  assert.match(needed, /test\/dollars\.test\.ts import assert.*cartTotal\(\[\{ productId: 'mug', quantity: 1 \}\]\), 12\.5.*Its last failure.*1250 !== 12\.5/);
  // 4: the failing test, and the three runs.
  const failing = part(html, 'The failing test');
  assert.match(failing, /a \$20 cart pays for shipping test\/shipping\.test\.ts:5:1 AssertionError .*0 !== 5/);
  assert.match(read(html), /Together, this test fails a \$20 cart pays for shipping Blocked/);
  assert.match(failing, /This change and the landed code together Failed, exit code 1 env .*This change by itself Passed, exit code 0 .*The landed code by itself Passed, exit code 0/);
  assert.doesNotMatch(failing, /worktrees/);
  // 5: the agent's own part of the fix, without the landed code that was merged in.
  const fix = part(html, 'The fix');
  assert.match(fix, /without the landed code that was merged in\. src\/shipping\.ts \+1 −1 .*− return cartTotal\(lines\) >= 50 \? 0 : 5; \d+ \+ return cartTotal\(lines\) >= 5000 \? 0 : 5;/);
  assert.doesNotMatch(fix, /src\/(cart|checkout|invoice)\.ts/);
  // 6: where it is from.
  const made = read(`<body>${html.slice(html.indexOf('<footer>'))}`);
  assert.match(made, new RegExp(`Made by Orvyn from stored results on .*landed code ${git(t.repo, 'rev-parse', 'orvyn/integration~1').slice(0, 7)}, the blocked change ${second.head.slice(0, 7)}.*the fix ${third.head.slice(0, 7)}, landed as ${merged}\\..*prediction`));
  for (const secret of [t.repo, t.home, homedir()]) assert.ok(!html.includes(secret), secret);
});

test('nothing of a change reaches the report as markup, as a folder of this computer or as a key', async () => {
  process.env.REPORT_TEST_SECRET = 'plain-words-9d41c7';
  const t = await setup({ check: 'env -u NODE_TEST_CONTEXT node --test', impact: true });
  const a = await t.add('claude'), dir = t.engine.agent(a).worktree!;
  const markup = `<script>alert("x")</script></style><b title='y'>`;
  const token = t.token(a), github = `ghp_${'a1'.repeat(18)}`, anthropic = `sk-ant-api03-${'k9'.repeat(20)}`;
  const paths = [`${homedir()}/private/plan.txt`, '/Users/alice/Documents/a.txt', '/home/bob/.ssh/id_rsa', 'C:\\Users\\carol\\key.pem', 'file:///Users/dave/b.txt', `${t.repo}/a.ts`, `${dir}/a.ts`];
  const nasty = [markup, ...paths, token, github, anthropic, 'Bearer abcdef.123456.ghijkl', process.env.REPORT_TEST_SECRET].join(' ');
  t.write(a, `// ${nasty}\n`);
  t.write(a, Array.from({ length: 450 }, (_, i) => `line ${i}`).join('\n'), 'z.txt');
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'test/x.test.ts'), `import { test } from 'node:test';\nconsole.log(process.cwd());\ntest(${JSON.stringify(`${markup} ${github} /Users/erin/x`)}, () => { throw new Error(${JSON.stringify(nasty)} + ' ' + process.cwd() + ' ' + 'y'.repeat(3000)); });\n`);
  const { id } = await t.engine.submitChange(a, `Say ${markup} ${'.'.repeat(30)} ${github} ${paths[1]} ${token}`);
  await change(t, id, 'blocked');
  const html = await report(t, id);
  harmless(html);
  for (const raw of [markup, '<b title', 'alert("x")', token, github, anthropic, 'abcdef.123456', process.env.REPORT_TEST_SECRET, homedir(), t.home, t.repo, dir, 'alice', 'bob', 'carol', 'dave', 'erin', '/var/folders', 'file://', 'worktrees', 'ghp_'])
    assert.ok(!html.includes(raw), `${raw} at ${html.slice(Math.max(0, html.indexOf(raw) - 80), html.indexOf(raw) + 80)}`);
  // It is all still there to read.
  assert.match(read(html), /alert\("x"\)<\/script><\/style>|<script>alert/);
  assert.match(read(html), /~\/private\/plan\.txt ~\/Documents\/a\.txt ~\/\.ssh\/id_rsa ~\\key\.pem ~\/b\.txt a\.ts a\.ts \[hidden key\]/);
  assert.equal(headline(html).startsWith(`#1 “Say <script>`), true);
  // Long diffs and outputs are cut, and say so.
  assert.match(read(html), /yyy \[cut: [\d,]+ more characters\]/);
  assert.match(read(html), /line 0 .*Cut here: \d+ more lines of this diff are not shown\./);
  assert.doesNotMatch(html, /line 449/);
  assert.match(headline(html), /failed its tests by itself$/);
  delete process.env.REPORT_TEST_SECRET;
});

test('a conflict names the files and what landed in them, and the fix shows how the markers were resolved', async () => {
  const t = await setup({ check: 'true', impact: true });
  const a = await t.add('claude'), b = await t.add('codex');
  t.write(a, 'one\nTWO from a\nthree\n'); t.write(b, 'one\ntwo from b\nthree\n');
  const first = await t.engine.submitChange(a, 'Shout');
  await change(t, first.id, 'awaiting');
  const second = await t.engine.submitChange(b, 'Explain');
  await t.queue.land(first.id);
  await change(t, second.id, 'blocked');
  const open = await report(t, second.id);
  assert.equal(headline(open), '#2 “Explain” conflicted with #1 “Shout” in a.ts');
  assert.match(part(open, 'What each side changed'), /Git could not merge a\.ts What landed in this file: a\.ts \+1 −1 .*\+ TWO from a/);
  assert.doesNotMatch(open, /<h2>(The failing|The fix|What one side said)/);

  t.finish(b);
  await t.heard(b, 2);
  assert.match(readFileSync(join(t.engine.agent(b).worktree!, 'a.ts'), 'utf8'), /^<<<<<<< /m);
  t.write(b, 'one\nTWO from a and b\nthree\n');
  const third = await t.engine.submitChange(b, 'Keep both');
  await change(t, third.id, 'awaiting');
  await t.queue.land(third.id);
  assert.match(part(await report(t, second.id), 'The fix'), /with its conflict markers\. a\.ts \+1 −5 .*− <<<<<<<.*− two from b .*− TWO from a .*\+ TWO from a and b/);
});

test('a folder that is only named tmp stays, and a long line of slashes is quick', () => {
  const here = { roots: [], worktrees: '/o/worktrees', home: '/h/me', secrets: [] };
  assert.equal(hide('+++ b/src/tmp/a.ts http://x.dev/tmp/b cwd=/tmp/c', here), '+++ b/src/tmp/a.ts http://x.dev/tmp/b cwd=…/c');
  // A minified file or a source map in a diff. A search that runs to the end of the line from every slash would take minutes.
  const started = Date.now();
  hide('/a'.repeat(100_000), here);
  assert.ok(Date.now() - started < 5000);
});
