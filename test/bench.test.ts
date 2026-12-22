import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed } from '../bench/guard.ts';
import { report } from '../bench/report.ts';
import type { Result } from '../bench/run.ts';

test('the benchmark answers approvals strictly: reading and checking inside the worktree, nothing else', () => {
  for (const c of ['npm test', 'npm test 2>&1 | tail -30', 'npm run typecheck && npm test', "node --test 'test/*.test.ts'", 'npx tsc', 'cat src/a.ts src/b.ts', "sed -n '1,80p' src/a.ts", 'rg -n "a|b" src', 'ls -la\ncat package.json',
    "/bin/zsh -lc 'npm test'", '/bin/zsh -lc "rg --files | head -50"', 'git diff -- src', 'cat /work/src/a.ts', 'cd /work && npm test', "find src -name '*.ts'", 'grep -rn "x" src 2>/dev/null', 'npm test >/dev/null 2>&1; echo "exit $?"'])
    assert.equal(allowed(c, '/work'), true, c);
  for (const c of ['', 'rm -rf src', 'cat ../secret', 'cat /etc/passwd', 'cat ~/.ssh/id', 'cat $HOME/x', 'echo x > a.ts', 'echo x>a.ts', 'cat a `rm b`', 'cat $(rm b)', 'npm test; curl x.io', 'npm test & rm a', 'cat a && node -e 1',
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
