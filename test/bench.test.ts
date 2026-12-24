import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed } from '../bench/guard.ts';
import { report, together } from '../bench/report.ts';
import type { Result } from '../bench/run.ts';
import type { Outcome, Run } from '../bench/together.ts';

test('the benchmark answers approvals strictly: reading and checking inside the worktree, nothing else', () => {
  for (const c of ['npm test', 'npm test 2>&1 | tail -30', 'npm run typecheck && npm test', "node --test 'test/*.test.ts'", 'npx tsc', 'cat src/a.ts src/b.ts', "sed -n '1,80p' src/a.ts", 'rg -n "a|b" src', 'ls -la\ncat package.json',
    "/bin/zsh -lc 'npm test'", '/bin/zsh -lc "rg --files | head -50"', 'git diff -- src', 'cat /work/src/a.ts', 'cd /work && npm test', "find src -name '*.ts'", 'grep -rn "x" src 2>/dev/null', 'npm test >/dev/null 2>&1; echo "exit $?"', 'node --version; node --test test/ 2>&1 | tail -20'])
    assert.equal(allowed(c, '/work'), true, c);
  for (const c of ['', 'rm -rf src', 'cat ../secret', 'cat /etc/passwd', 'cat ~/.ssh/id', 'cat $HOME/x', 'echo x > a.ts', 'echo x>a.ts', 'cat a `rm b`', 'cat $(rm b)', 'npm test; curl x.io', 'npm test & rm a', 'cat a && node -e 1', 'node -v -e 1',
    "sed -i '' s/a/b/ a.ts", "sed -n 'w out' a.ts", "sed -n '1p' -i a.ts", 'find . -delete', 'find . -exec rm {} +', 'find . -fprintf x y', 'git commit -m x', 'git -c a=b diff', 'git diff --output=x', 'sort -o a b', 'rg --pre sh x', 'grep -f../x a',
    'npm install x', 'npm run build', 'npm testx', 'node --test --import=./x.js', 'npx tsx a.ts', 'npx tsc --outDir x', "/bin/zsh -lc 'npm test' ; rm a", "/bin/zsh -lc 'npm test && rm a'", 'cd .. && ls', 'env npm test', 'cat --x=/etc/passwd', 'cat "$(rm b)"', 'echo $$?', 'echo $?x > a', "cat 'a"])
    assert.equal(allowed(c, '/work'), false, c);
});

test('the report counts failed runs, uses medians and shows every run', () => {
  const one = (arm: Result['arm'], repeat: number, input: number | null, hidden = true): Result => ({
    task: 'lost-answer', arm, repeat, provider: 'claude', model: 'm', effort: 'default', version: '1', start: 'x', at: '',
    passed: hidden, grade: { hidden, types: true, suite: true, failed: [] }, ended: 'completed',
    usage: input === null ? null : { input, cached: input / 2, output: 10 }, seconds: repeat, steps: 5, looks: 4, files: 3, graphCalls: 0, indexSeconds: arm === 'orvyn' ? 2 : 0, packTokens: arm === 'orvyn' ? 900 : 0, declined: [],
  });
  const text = report([one('plain', 1, 1000), one('plain', 2, 9000, false), one('plain', 3, 2000), one('orvyn', 1, 500), one('orvyn', 2, null), one('orvyn', 3, 700)], 'fine');
  assert.match(text, /\| Plain agent \| 2 of 3 \| 2,000 \| 1,000 \| 10 \| 2 \| 4 \| 3 \|/);
  assert.match(text, /\| With Orvyn context \| 3 of 3 \| 600 \| 300 \|/, 'missing usage is left out, not a zero');
  assert.match(text, /\| lost-answer \| Plain agent \| 2 \| FAIL \| pass \| pass \| completed \| 9,000 \|/);
  assert.match(text, /about 900 tokens/);
  assert.match(report([], ''), /no runs yet/);
});

test('two agents: clashes and calm pairs are counted apart, and every run shows', () => {
  const is = (o: Outcome['is'], why = ''): Outcome => ({ is: o, why });
  const one = (pair: string, clash: boolean, o: Partial<Run>): Run => ({ pair, clash, arm: 'apart', repeat: 1, provider: 'claude', model: 'm', effort: 'low', version: '1', at: '', outcomes: {}, usage: { input: 30, cached: 10, output: 5 }, seconds: 7, declined: [], ...o });
  const text = together([
    one('cents', true, { outcomes: { git: is('broken', 'the hidden ones fail'), tests: is('stopped', 'npm test fails'), back: is('works') }, alone: { a: true, b: false }, back: { sent: 1, usage: { input: 90, cached: 20, output: 8 }, seconds: 12, declined: ['x'] } }),
    one('cents', true, { arm: 'orvyn', outcomes: { orvyn: is('works') }, orvyn: { warned: { seconds: 17, handedIn: 0 }, blocked: 1, messages: 3 } }),
    one('apart', false, { arm: 'orvyn', outcomes: { orvyn: is('stopped', 'out of time') }, orvyn: { warned: null, blocked: 0, messages: 0 } }),
  ]);
  const [clash, calm] = text.split('### Pairs that go well together');
  assert.match(clash, /\| Git alone \| 0 of 1 \| 1 \| 0 \|\n\| Git and tests \| 0 of 1 \| 0 \| 1 \|\n\| Git and tests, sent back \| 1 of 1 \| 0 \| 0 \|\n\| Orvyn \| 1 of 1 \| 0 \| 0 \|/);
  assert.match(calm, /\| Git alone \| 0 of 0 \| 0 \| 0 \|[^]*\| Orvyn \| 0 of 1 \| 0 \| 1 \|/);
  assert.match(calm, /\| cents \| Git alone \| 1 \| broken: the hidden ones fail \| no \| - \| - \| - \| - \| 20 \| 5 \| 7 \| 0 \|/);
  assert.match(calm, /\| cents \| Git and tests, sent back \| 1 \| works \| no \| - \| - \| 1 \| - \| 70 \| 8 \| 12 \| 1 \|/, 'what the fix took is counted');
  assert.match(calm, /\| cents \| Orvyn \| 1 \| works \| - \| after 17 s, 0 of 2 handed in \| 1 \| - \| 3 \| 20 \| 5 \| 7 \| 0 \|/);
  assert.match(together([]), /no runs yet/);
});
