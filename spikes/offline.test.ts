import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Project, SyntaxKind } from 'ts-morph';
import { git, startMcp, tempRepo } from './shared.ts';

const typechecks = (dir: string, ...files: string[]) => {
  try {
    execFileSync(resolve('node_modules/.bin/tsc'), ['--noEmit', '--strict', '--allowImportingTsExtensions', '--module', 'nodenext', ...files], { cwd: dir, stdio: 'pipe' });
    return true;
  } catch (e) {
    assert.match(String((e as { stdout: Buffer }).stdout), /discount\.ts.*TS2362/); // the real break, not a bad flag
    return false;
  }
};

test('two changes merge cleanly in git but fail together', () => {
  const repo = tempRepo({ 'total.ts': 'export const total = (xs: number[]): number => xs.length;\n' });
  const [a, b, both] = ['a', 'b', 'both'].map((n) => { git(repo, 'worktree', 'add', '-q', '-b', n, `${repo}-${n}`); return `${repo}-${n}`; });
  writeFileSync(join(a, 'total.ts'), 'export const total = (xs: number[]): { cents: number } => ({ cents: xs.length });\n');
  writeFileSync(join(b, 'discount.ts'), "import { total } from './total.ts';\nexport const discounted = (xs: number[]): number => total(xs) * 0.9;\n");
  for (const dir of [a, b]) { git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'change'); }
  assert(typechecks(a, 'total.ts'));
  assert(typechecks(b, 'total.ts', 'discount.ts'));
  git(both, 'merge', '-q', '--no-edit', 'a');
  git(both, 'merge', '-q', '--no-edit', 'b'); // throws on conflict
  assert.equal(typechecks(both, 'total.ts', 'discount.ts'), false);
});

test('the TypeScript compiler finds callers through an aliased import', () => {
  const p = new Project({ useInMemoryFileSystem: true });
  const total = p.createSourceFile('total.ts', 'export function total() { return 1 }');
  p.createSourceFile('cart.ts', "import { total as sum } from './total'; export const cart = () => sum()");
  p.createSourceFile('other.ts', 'function total() { return 2 } export const x = total()');
  const callers = total.getFunctionOrThrow('total').findReferencesAsNodes()
    .filter((n) => n.getParentIfKind(SyntaxKind.CallExpression)).map((n) => n.getSourceFile().getBaseName());
  assert.deepEqual(callers, ['cart.ts']);
});

test('SQLite has full-text search', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create virtual table symbols using fts5(name, doc)');
  db.prepare('insert into symbols values (?, ?)').run('total', 'sum of cart lines');
  assert.equal(db.prepare("select name from symbols where symbols match 'cart'").get()?.name, 'total');
});

test('the tool server refuses unknown tokens', async () => {
  const { url } = await startMcp({ good: 'agent' });
  for (const token of ['bad', '', 'constructor']) {
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status, 401);
  }
});
