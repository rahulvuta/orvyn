// Writes bench/RESULTS.md, and the numbers the Usage page takes from it, from the files in bench/results. Every number there comes from this script.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Benchmark, Medians } from '../src/shared/savings.ts';
import type { Arm, Result } from './run.ts';
import type { Run, Way } from './together.ts';

const middle = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : NaN; };
const show = (n: number) => Number.isNaN(n) ? '-' : Math.round(n).toLocaleString('en-US');
const table = (head: string[], rows: (string | number)[][]) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const NAMES: Record<Arm, string> = { plain: 'Plain agent', orvyn: 'With Orvyn context' };
const arms: Arm[] = ['plain', 'orvyn'];
const COLUMNS: Record<keyof Medians, (r: Result) => number | null | undefined> = { input: (r) => r.usage?.input, fresh: (r) => r.usage && r.usage.input - r.usage.cached, output: (r) => r.usage?.output, seconds: (r) => r.seconds, looks: (r) => r.looks, files: (r) => r.files };
const medians = (rs: Result[]) => Object.fromEntries(Object.entries(COLUMNS).map(([k, get]) => [k, middle(rs.map(get).filter((n) => typeof n === 'number'))])) as Medians;
const kindOf = (r: Result) => `${r.provider}, ${r.model}, ${r.effort} effort, ${r.version}`;

/** What the Usage page needs: the medians of the tables below, per kind of agent. */
export const numbers = (results: Result[]): Benchmark[] => [...Map.groupBy(results, kindOf)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([kind, mine]) => {
  const arm = (rs: Result[]) => Object.fromEntries(arms.map((a) => [a, medians(rs.filter((r) => r.arm === a))])) as Record<Arm, Medians>;
  const passed = (a: Arm) => mine.filter((r) => r.arm === a && r.passed).length, runs = (a: Arm) => mine.filter((r) => r.arm === a).length;
  return { kind, provider: mine[0].provider, model: mine[0].model, runs: { plain: runs('plain'), orvyn: runs('orvyn') }, passed: { plain: passed('plain'), orvyn: passed('orvyn') }, tasks: Object.fromEntries([...Map.groupBy(mine, (r) => r.task)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([task, rs]) => [task, arm(rs)])) };
});

const WAYS: Record<Way, string> = { git: 'Git alone', tests: 'Git and tests', back: 'Git and tests, sent back', orvyn: 'Orvyn' };
const ways = Object.keys(WAYS) as Way[];
const cost = ({ usage: u, seconds, declined }: Pick<Run, 'usage' | 'seconds' | 'declined'>) => [show(u.input - u.cached), show(u.output), seconds, declined.length];

/** Two agents at the same time, apart and with Orvyn. */
export function together(runs: Run[]): string {
  if (!runs.length) return 'There are no runs yet.';
  return [...Map.groupBy(runs, (r) => `${r.provider}, ${r.model}, ${r.effort} effort, ${r.version}`)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([kind, mine]) => {
    const counts = (clash: boolean) => table(['', 'Works', 'Broken code landed', 'Stopped for a person'], ways.map((w) => {
      const got = mine.filter((r) => r.clash === clash).flatMap((r) => r.outcomes[w] ?? []), n = (is: string) => got.filter((o) => o.is === is).length;
      return [WAYS[w], `${n('works')} of ${got.length}`, n('broken'), n('stopped')];
    }));
    const rows = mine.flatMap((r) => ways.filter((w) => r.outcomes[w]).map((w) => ({ r, w, o: r.outcomes[w]! }))).sort((a, b) => a.r.pair.localeCompare(b.r.pair) || a.r.repeat - b.r.repeat || ways.indexOf(a.w) - ways.indexOf(b.w));
    return [
      `**${kind}**`,
      '### Pairs that break each other', counts(true),
      '### Pairs that go well together', counts(false),
      '### Every run',
      table(['Pair', '', 'Run', 'Result', 'Each right alone', 'First warning', 'Blocked', 'Sent back', 'Messages', 'New tokens in', 'Tokens out', 'Seconds', 'Declined commands'], rows.map(({ r, w, o }) => [
        r.pair, WAYS[w], r.repeat, o.why ? `${o.is}: ${o.why}` : o.is, r.alone ? (r.alone.a && r.alone.b ? 'yes' : 'no') : '-',
        r.orvyn?.warned ? `after ${r.orvyn.warned.seconds} s, ${r.orvyn.warned.handedIn} of 2 handed in` : '-', r.orvyn?.blocked ?? '-', w === 'back' ? r.back!.sent : '-', r.orvyn?.messages ?? '-',
        ...cost(w === 'back' ? r.back! : r)])),
    ].join('\n\n');
  }).join('\n\n');
}

export function report(results: Result[], impact: string, runs: Run[] = []): string {
  if (!results.length) return '# Benchmark results\n\nThere are no runs yet. See [README.md](README.md).\n';
  const kinds = [...new Set(results.map(kindOf))].sort();
  const line = (rs: Result[]) => [
    `${rs.filter((r) => r.passed).length} of ${rs.length}`,
    ...Object.values(medians(rs)).map(show),
  ];
  const head = ['Passed', 'Tokens in', 'Not from cache', 'Tokens out', 'Seconds', 'Looks at code', 'Files opened'];
  const parts = kinds.map((kind) => {
    const mine = results.filter((r) => kindOf(r) === kind);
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
  return `${['# Benchmark results', 'Made by `npm run bench:report` from the files in [results](results). How it works and what it cannot show: [README.md](README.md).', ...parts, '## Impact prediction', impact, '## Two agents at once', 'Every run is in [together](together), with the code that landed and what the agents said.', together(runs)].join('\n\n')}\n`;
}

if (import.meta.main) {
  const saved = <T>(name: string): T[] => { const folder = join(import.meta.dirname, name); return existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(folder, f), 'utf8'))) : []; };
  const results = saved<Result>('results');
  const said = execFileSync(process.execPath, ['--test', '--test-name-pattern', 'prediction for known code', 'test/impact.test.ts'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' });
  const impact = /impact on known code: (.*)/.exec(said)![1];
  writeFileSync(join(import.meta.dirname, 'RESULTS.md'), report(results, `On a small example whose dependencies were worked out by hand: ${impact}. The case is in [test/impact.test.ts](../test/impact.test.ts).`, saved<Run>('together')));
  writeFileSync(join(import.meta.dirname, '../src/shared/benchmark.json'), `${JSON.stringify(numbers(results), null, 2)}\n`);
  console.log(`Wrote bench/RESULTS.md and src/shared/benchmark.json from ${results.length} runs.`);
}
