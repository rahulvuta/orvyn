import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { tempRepo } from '../spikes/shared.ts';
import { predict } from '../src/server/impact.ts';
import { diffText, head } from '../src/server/worktrees.ts';
import type { Impact } from '../src/shared/impact.ts';
import { parseDiff } from '../src/web/diff.ts';
import { byRisk } from '../src/web/risk.ts';

const gap = (n: number) => Array.from({ length: 12 }, (_, i) => `// ${n}.${i}`).join('\n');
const MONEY = `export function alone(): number {\n  return 1;\n}\n${gap(1)}\nexport function total(a: number): number {\n  return a;\n}\n${gap(2)}\nexport function tax(): number {\n  return 2;\n}\n${gap(3)}\nconsole.log('ready');\n`;
const before = {
  'README.md': 'old\n', 'a.css': 'a {}\n', 'package-lock.json': '{}\n', 'src/money.ts': MONEY,
  'src/shop.ts': "import { tax, total } from './money.ts';\nexport const pay = (): number => total(1) + tax();\nexport const show = (): number => total(2);\n",
  'src/idle.ts': 'export function idle(): number {\n  return 1;\n}\n',
};

async function change(edits: Record<string, string>) {
  const repo = tempRepo({ 'x.txt': '' });
  const commit = (files: Record<string, string>) => {
    for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body); }
    execFileSync('git', ['add', '-A'], { cwd: repo }); execFileSync('git', ['commit', '-qm', 'x'], { cwd: repo });
    return head(repo);
  };
  const base = await commit(before), now = await commit(edits);
  return { files: parseDiff(await diffText(repo, [`${base}...${now}`])), impact: predict({ repo, base, target: base, head: now }) };
}

test('what could break other code comes first, and only what is known to be routine is folded', async () => {
  const { files, impact } = await change({
    'README.md': 'new\n', 'a.css': 'a { b: c }\n', 'package-lock.json': '{ }\n', 'test/idle.test.ts': "import { test } from 'node:test';\ntest('x', () => {});\n",
    'src/idle.ts': 'export function idle(): number {\n  return 2;\n}\n', 'src/fresh.ts': "import { idle } from './idle.ts';\n\n/** New. */\nexport function fresh(): number {\n  return idle();\n}\n",
    'src/money.ts': MONEY.replace('return 1', 'return 10').replace('a: number', 'a: string').replace('return a', 'return Number(a)').replace('return 2', 'return 20').replace("'ready'", "'go'"),
  });
  const sorted = byRisk(files, impact)!;
  assert.deepEqual(sorted.map((f) => [f.path, f.level]), [['src/money.ts', 2], ['a.css', 1], ['README.md', 0], ['package-lock.json', 0], ['src/fresh.ts', 0], ['src/idle.ts', 0], ['test/idle.test.ts', 0]]);
  assert.deepEqual(sorted[0].parts.map((p) => [p.level, p.why, p.lines.filter((l) => l.kind === '+').map((l) => [l.new, l.text])]), [
    [2, ['total: the compiler rejects 2 places'], [[16, 'export function total(a: string): number {'], [17, '  return Number(a);']]],
    [1, ['tax: 1 place may behave differently'], [[32, '  return 20;']]],
    [1, [], [[46, "console.log('go');"]]],
    [0, [], [[2, '  return 10;']]],
  ]);
  // Every line is still there, with its number.
  for (const f of files) assert.deepEqual(sorted.find((s) => s.path === f.path)!.parts.flatMap((p) => p.lines).sort((a, b) => f.lines.findIndex((l) => l.text === a.text && l.old === a.old && l.new === a.new && l.kind === a.kind) - f.lines.findIndex((l) => l.text === b.text && l.old === b.old && l.new === b.new && l.kind === b.kind)), f.lines);
});

test('a removed function and a new description are found where they were', async () => {
  const { files, impact } = await change({ 'src/money.ts': MONEY.replace(/export function total[^}]*}\n/, '').replace('export function tax', '/** In cents. */\nexport function tax') });
  const [money] = byRisk(files, { ...impact, breaks: [] })!;
  assert.deepEqual(money.parts.map((p) => [p.level, p.why]), [[2, ['total: 2 places may break']], [2, ['tax: 1 place may behave differently']]]);
});

test('without a prediction that says enough, the diff stays as it is', async () => {
  const { files, impact } = await change({ 'src/idle.ts': 'export function idle(): number {\n  return 3;\n}\n' });
  assert.equal(byRisk(files, null), null);
  assert.equal(byRisk(files, { ...impact, problem: 'stopped' }), null);
  const old: Impact = { ...impact, changes: impact.changes.map(({ used, oldLines, newLines, ...c }) => c) };
  assert.equal(byRisk(files, old), null);
  assert.equal(byRisk(files, impact)![0].level, 0);
  assert.equal(byRisk(files, { ...impact, breaks: [{ id: 'src/else.ts#x', file: 'src/else.ts', line: 1, message: 'no' }] })![0].level, 1, 'something breaks and nobody knows why');
});
