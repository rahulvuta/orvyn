// Writes bench/RESULTS.md from the files in bench/results. Every number there comes from this script.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Arm, Result } from './run.ts';

const middle = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : NaN; };
const show = (n: number) => Number.isNaN(n) ? '-' : Math.round(n).toLocaleString('en-US');
const table = (head: string[], rows: (string | number)[][]) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const NAMES: Record<Arm, string> = { plain: 'Plain agent', orvyn: 'With Orvyn context' };
const arms: Arm[] = ['plain', 'orvyn'];

export function report(results: Result[], impact: string): string {
  if (!results.length) return '# Benchmark results\n\nThere are no runs yet. See [README.md](README.md).\n';
  const kinds = [...new Set(results.map((r) => `${r.provider}, ${r.model}, ${r.effort} effort, ${r.version}`))].sort();
  const line = (rs: Result[]) => [
    `${rs.filter((r) => r.passed).length} of ${rs.length}`,
    ...[(r: Result) => r.usage?.input, (r: Result) => r.usage && r.usage.input - r.usage.cached, (r: Result) => r.usage?.output, (r: Result) => r.seconds, (r: Result) => r.looks, (r: Result) => r.files]
      .map((get) => show(middle(rs.map(get).filter((n) => typeof n === 'number')))),
  ];
  const head = ['Passed', 'Tokens in', 'Not from cache', 'Tokens out', 'Seconds', 'Looks at code', 'Files opened'];
  const parts = kinds.map((kind) => {
    const mine = results.filter((r) => `${r.provider}, ${r.model}, ${r.effort} effort, ${r.version}` === kind);
    const withContext = mine.filter((r) => r.arm === 'orvyn');
    return [
      `## ${kind}`,
      'All tasks together. Passed counts runs; the other numbers are medians for one run.',
      table(['', ...head], arms.map((a) => [NAMES[a], ...line(mine.filter((r) => r.arm === a))])),
      `Orvyn's own cost, not in the seconds above: ${middle(withContext.map((r) => r.indexSeconds)).toFixed(1)} s to read the code once, and about ${show(middle(withContext.map((r) => r.packTokens)))} tokens of context at the start, which are in the tokens above.`,
      '### By task',
      table(['Task', '', ...head], [...new Set(mine.map((r) => r.task))].sort().flatMap((t) => arms.map((a) => [t, NAMES[a], ...line(mine.filter((r) => r.task === t && r.arm === a))]))),
      '### Every run',
      table(['Task', '', 'Run', 'Hidden tests', 'Types', 'Old tests', 'Ended', 'Tokens in', 'From cache', 'Tokens out', 'Seconds', 'Looks', 'Files', 'Graph calls', 'Declined commands'],
        [...mine].sort((a, b) => a.task.localeCompare(b.task) || arms.indexOf(a.arm) - arms.indexOf(b.arm) || a.repeat - b.repeat).map((r) => [r.task, NAMES[r.arm], r.repeat, ...[r.grade.hidden, r.grade.types, r.grade.suite].map((ok) => ok ? 'pass' : 'FAIL'), r.ended,
          show(r.usage?.input ?? NaN), show(r.usage?.cached ?? NaN), show(r.usage?.output ?? NaN), r.seconds, r.looks, r.files, r.graphCalls, r.declined.length])),
    ].join('\n\n');
  });
  return `${['# Benchmark results', 'Made by `npm run bench:report` from the files in [results](results). How it works and what it cannot show: [README.md](README.md).', ...parts, '## Impact prediction', impact].join('\n\n')}\n`;
}

if (import.meta.main) {
  const folder = join(import.meta.dirname, 'results');
  const results = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(folder, f), 'utf8')) as Result) : [];
  const said = execFileSync(process.execPath, ['--test', '--test-name-pattern', 'prediction for known code', 'test/impact.test.ts'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
  const impact = /impact on known code: (.*)/.exec(said)![1];
  writeFileSync(join(import.meta.dirname, 'RESULTS.md'), report(results, `On a small example whose dependencies were worked out by hand: ${impact}. The case is in [test/impact.test.ts](../test/impact.test.ts).`));
  console.log(`Wrote bench/RESULTS.md from ${results.length} runs.`);
}
