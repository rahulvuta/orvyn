import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { tempRepo } from '../spikes/shared.ts';
import { diff, head } from '../src/server/worktrees.ts';
import { parseDiff } from '../src/web/diff.ts';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -4,3 +4,3 @@ export function total() {
 keep
--- an old comment
+++ a new comment
 end
diff --git a/logo.png b/logo.png
new file mode 100644
index 000..333
Binary files /dev/null and b/logo.png differ
`;

test('a diff is split into files with line numbers and counts', () => {
  const [a, logo] = parseDiff(DIFF);
  assert.deepEqual({ path: a.path, added: a.added, removed: a.removed }, { path: 'src/a.ts', added: 1, removed: 1 });
  assert.deepEqual(a.lines, [
    { kind: '@', old: null, new: null, text: 'export function total() {' },
    { kind: ' ', old: 4, new: 4, text: 'keep' },
    { kind: '-', old: 5, new: null, text: '-- an old comment' },
    { kind: '+', old: null, new: 5, text: '++ a new comment' },
    { kind: ' ', old: 6, new: 6, text: 'end' },
  ]);
  assert.equal(logo.path, 'logo.png');
  assert.deepEqual(logo.lines.map((l) => l.text), ['new file mode 100644', 'Binary files /dev/null and b/logo.png differ']);
});

test('an empty diff has no files', () => {
  assert.deepEqual(parseDiff(''), []);
});

// Git settings and non-ASCII names both change the headers the parser reads.
test('an agent’s diff names its files whatever the user’s git settings are', async () => {
  const repo = tempRepo({ 'café.txt': 'one\n' });
  execFileSync('git', ['config', 'diff.noprefix', 'true'], { cwd: repo });
  const base = await head(repo);
  writeFileSync(join(repo, 'café.txt'), 'two\n');
  assert.deepEqual(parseDiff(await diff(repo, base)).map((f) => f.path), ['café.txt']);
});

test('quitting while Orvyn looks at the work of an agent leaves no temporary folder', () => {
  const repo = tempRepo({ 'a.txt': 'a\n' }), tmp = mkdtempSync(join(tmpdir(), 'orvyn-quit-'));
  const code = `
    import { readdirSync } from 'node:fs';
    const { diff } = await import(${JSON.stringify(join(import.meta.dirname, '../src/server/worktrees.ts'))});
    void diff(${JSON.stringify(repo)}, 'HEAD');
    while (!readdirSync(process.env.TMPDIR).length) await new Promise((r) => setImmediate(r));
    console.log(readdirSync(process.env.TMPDIR).length);
    process.exit(0);`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TMPDIR: tmp } });
  assert.equal(out.toString().trim(), '1', 'it quit in the middle');
  assert.deepEqual(readdirSync(tmp), []);
});
