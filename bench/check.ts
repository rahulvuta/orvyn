// Proves the tasks are fair without running a model: the hidden tests must fail before the work and pass after a known good solution.
import { rmSync } from 'node:fs';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { grade, prepare, seeded, tasks } from './tasks.ts';

const only = process.argv.slice(2);
let bad = false;
// One task at a time, because the old tests keep several processor cores busy.
for (const task of only.length ? only : tasks) await Promise.all([false, true].map(async (solved) => {
  const { root, repo } = await prepare(task, solved);
  await promisify(execFile)('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: repo });
  // Without a seeded bug the untouched code is Orvyn itself, whose own tests already ran.
  const old = solved || seeded(task);
  const g = await grade(task, repo, repo, old);
  const ok = g.types && g.suite && g.hidden === solved;
  bad ||= !ok;
  console.log(`${ok ? 'ok ' : 'BAD'} ${task}, ${solved ? 'solved' : 'untouched'}: hidden tests ${g.hidden ? 'pass' : 'fail'}, types ${g.types ? 'pass' : 'fail'}, old tests ${!old ? 'skipped' : g.suite ? 'pass' : 'fail'}${g.failed.length ? `\n      ${g.failed.join('\n      ')}` : ''}`);
  rmSync(root, { recursive: true, force: true });
}));
process.exitCode = bad ? 1 : 0;
