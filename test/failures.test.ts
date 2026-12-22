import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failures, report } from '../src/server/failures.ts';

// Real output, shortened, but for Jest's, which follows its documentation.
const spec = `✔ fine (0.5ms)
✖ adds up (6.1ms)
✖ throws (0.2ms)
ℹ tests 3
ℹ fail 2

✖ failing tests:

test at test/a.test.ts:3:1
✖ adds up (6.1ms)
  AssertionError [ERR_ASSERTION]: a $20 cart pays
  
  1500 !== 15
  
      at TestContext.<anonymous> (file:///w/test/a.test.ts:3:32)
      at Test.run (node:internal/test_runner/test:1201:25) {
    generatedMessage: false,
    code: 'ERR_ASSERTION',
  }

test at test/a.test.ts:5:1
✖ throws (0.2ms)
  TypeError: Cannot read properties of undefined (reading 'cents')
      at total (file:///w/src/cart.ts:2:29)
      at Test.run (node:internal/test_runner/test:1201:25)`;

test('only what failed is told, with the error and the lines of the repository', () => {
  assert.deepEqual(failures(spec), [
    { name: 'adds up (test/a.test.ts:3:1)', error: '  AssertionError [ERR_ASSERTION]: a $20 cart pays\n  \n  1500 !== 15\n  \n      at TestContext.<anonymous> (file:///w/test/a.test.ts:3:32)' },
    { name: 'throws (test/a.test.ts:5:1)', error: "  TypeError: Cannot read properties of undefined (reading 'cents')\n      at total (file:///w/src/cart.ts:2:29)" },
  ]);
});

test('other tools are read, too', () => {
  const tap = "not ok 1 - group\n  ---\n  location: '/w/a.mjs:4:1'\n  failureType: 'subtestsFailed'\n  error: '1 subtest failed'\n  ...\nnot ok 2 - adds up\n  ---\n  location: '/w/a.mjs:3:1'\n  failureType: 'testCodeFailure'\n  error: |-\n    1500 !== 15\n    \n  code: 'ERR_ASSERTION'\n  stack: |-\n    total (file:///w/a.mjs:3:32)\n    Test.run (node:internal/test_runner/test:1201:25)\n  ...\n1..2";
  assert.deepEqual(failures(tap), [{ name: 'adds up (/w/a.mjs:3:1)', error: '    1500 !== 15\n    at total (file:///w/a.mjs:3:32)' }]);
  const vitest = `⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  v.test.ts > cart > adds up\n FAIL  v.test.ts > cart > again\nAssertionError: expected 1500 to be 15\n ❯ v.test.ts:2:57\n      1| import {test} from "vitest";\n\n${'⎯'.repeat(24)}[1/2]⎯\n`;
  assert.deepEqual(failures(vitest), [{ name: 'v.test.ts > cart > adds up, v.test.ts > cart > again', error: 'AssertionError: expected 1500 to be 15\n ❯ v.test.ts:2:57' }]);
  const jest = 'FAIL ./cart.test.js\n  ● Console\n\n    console.log\n      hi\n\n  ● cart › adds up\n\n    expect(received).toBe(expected)\n\n    Expected: 15\n    Received: 1500\n\n      at Object.toBe (cart.test.js:3:9)\n      at run (node_modules/jest/x.js:1:1)\n\nTest Suites: 1 failed, 1 total\n';
  assert.deepEqual(failures(jest), [{ name: 'cart › adds up', error: '    expect(received).toBe(expected)\n\n    Expected: 15\n    Received: 1500\n\n      at Object.toBe (cart.test.js:3:9)' }]);
  const pytest = '=================== FAILURES ===================\n__________________ test_total __________________\n\n    def test_total():\n>       assert total([1, 2]) == 3\nE       assert 300 == 3\n\ntest_a.py:5: AssertionError\n=========== short test summary info ============\nFAILED test_a.py::test_total - assert 300 == 3\n';
  assert.deepEqual(failures(pytest), [{ name: 'test_total', error: '>       assert total([1, 2]) == 3\nE       assert 300 == 3\ntest_a.py:5: AssertionError' }]);
  assert.deepEqual(failures("src/a.ts(2,1): error TS2304: Cannot find name 'foo'.\n"), [{ name: 'src/a.ts:2', error: "error TS2304: Cannot find name 'foo'." }]);
});

test('what cannot be told for sure is not guessed', () => {
  assert.deepEqual(failures('make: *** [check] Error 1'), []);
  assert.deepEqual(failures("SyntaxError: Unexpected token\n✖ failing tests:\n\ntest at a.test.ts:1:1\n✖ a.test.ts (30ms)\n  'test failed'"), [], 'the reason stands elsewhere');
  assert.equal(report([]), '');
});

test('a report stays short and leaves out what failed before', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ name: `t${i} (a.ts:${i + 1}:1)`, error: 'x'.repeat(3000) }));
  const text = report(many);
  assert.ok(text.length < 7000, `${text.length}`);
  assert.match(text, /\[cut\]/);
  assert.match(text, /5[0-9] more fail:\nt/);
  assert.equal(report([{ name: 'old (a.ts:9:1)', error: 'e' }, { name: 'new (a.ts:2:1)', error: 'mine' }], ['old (a.ts:4:1)']), 'new (a.ts:2:1)\nmine\n\n1 more fail in the landed code without your change, too.');
});
