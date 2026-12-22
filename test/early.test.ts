import assert from 'node:assert/strict';
import { test } from 'node:test';
import { earlyRun } from '../src/server/early.ts';

const files = (o: Record<string, string>) => (f: string) => o[f] ?? '';
const scripts = (s: Record<string, string>, more = {}) => files({ 'package.json': JSON.stringify({ scripts: s }), ...more });
const command = (check: string, test: string, paths: string[], more = {}) => earlyRun(check, scripts({ test, unit: test }, more))?.command(paths);

test('a check is cut down to some files and keeps its flags', () => {
  assert.equal(command('npm test', "node --import tsx --test --test-reporter=tap 'test/**/*.test.ts'", ['test/a.test.ts']), 'node --import tsx --test --test-reporter=tap test/a.test.ts');
  assert.equal(command('NODE_ENV=test npm run unit -- --coverage=false', 'vitest run --config v.ts src', ['src/a.test.ts']), 'NODE_ENV=test npx --no-install vitest run src/a.test.ts --config v.ts --coverage=false');
  assert.equal(command('yarn unit', 'jest --ci', ['a.test.js']), 'npx --no-install jest --runTestsByPath a.test.js --ci');
  assert.equal(command('pnpm test', 'npm run unit', ['a.test.js']), undefined, 'a script that calls itself');
  assert.equal(earlyRun('python -m pytest -q -k "not slow" tests', files({}))!.command(['tests/test_a.py']), 'python -m pytest tests/test_a.py -q -k "not slow"');
});

test('file names cannot act on the shell or read as flags', () => {
  assert.equal(earlyRun('jest', files({}))!.command(['a b.test.js', "it's.test.js", '-x.test.js', '$(rm).test.js']), "jest --runTestsByPath 'a b.test.js' 'it'\\''s.test.js' ./-x.test.js '$(rm).test.js'");
});

test('only files that the check itself runs count', () => {
  const runs = (check: string, path: string, read = files({})) => earlyRun(check, read)!.runs(path);
  assert.deepEqual(['test/a.test.ts', 'test/deep/a.test.ts', 'e2e/a.test.ts'].map((p) => runs('node --test test/**.test.ts', p)), [true, false, false]);
  assert.deepEqual(['a.test.ts', 'test/helper.js', 'src/a.ts', 'a.spec.ts'].map((p) => runs('node --test', p)), [true, true, false, false]);
  assert.deepEqual(['src/a.test.ts', 'e2e/a.test.ts', 'src/a.ts'].map((p) => runs('jest src/', p)), [true, false, false]);
  const settings = files({ 'pyproject.toml': '[tool.pytest.ini_options]\ntestpaths = [\n  "tests",\n]\n' });
  assert.deepEqual(['tests/test_a.py', 'slow/test_a.py', 'tests/help.py'].map((p) => runs('pytest', p, settings)), [true, false, false]);
});

test('whatever is not known for sure gets no early run', () => {
  for (const check of ['', 'true', 'make test', 'npm test; true', 'npm test && npm run lint', 'npm test --silent', 'npm run nothing', '! jest', 'jest $FILES', 'jest `ls`', 'node test.js', 'jest --strange thing', 'vitest', "A='x y' jest", 'pytest tests::x --odd y'])
    assert.equal(earlyRun(check, scripts({ test: 'jest' })), null, check);
  assert.equal(earlyRun('npm test', scripts({ test: 'jest', pretest: 'tsc' })), null, 'something runs before it');
  assert.equal(earlyRun('npm test', files({})), null);
  assert.equal(earlyRun('pytest', files({ 'pytest.ini': '[pytest]\nnorecursedirs = old\n' })), null);
});
