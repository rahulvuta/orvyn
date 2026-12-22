import type { Provider, Usage } from './types.ts';
import benchmark from './benchmark.json' with { type: 'json' };

/** Medians of one run. `input` counts all tokens read, `fresh` those that did not come from the cache. */
export type Medians = Record<'input' | 'fresh' | 'output' | 'seconds' | 'looks' | 'files', number>;
type Arms<T> = { plain: T; orvyn: T };
/** One kind of agent in the benchmark, alone and with Orvyn's context. */
export type Benchmark = { kind: string; provider: Provider; model: string; runs: Arms<number>; passed: Arms<number>; tasks: Record<string, Arms<Medians>> };

/** Written by `npm run bench:report`. Never edit it by hand. */
export const BENCHMARK = benchmark as Benchmark[];
/** Why the seconds of the benchmark say nothing. Empty them here once it ran on a quiet computer, see bench/README.md. */
const TIME_PROBLEM = 'Other work ran on the computer during the benchmark, so its times cannot be trusted.';
/** Below this many finished agents one unusual task would decide the estimate. */
export const ENOUGH = 5;

/** What the event log says about the agents of a project. Only counts, no estimate. */
export type Evidence = {
  agents: number;
  /** Agents that got context with their first message, and its size. */
  given: number;
  packTokens: number;
  /** Input of the agents an estimate may use: they write code, got context, finished, and their provider reported. */
  finished: { input: number; cached: number }[];
  /** For all finished agents with context: files it gave code from, and those of them no tool call names. */
  files: number;
  unopened: number;
  graphCalls: number;
  /** Changes the queue stopped before they landed. */
  blocked: number;
  /** Read by agents that write no code, such as reviewers. Extra work an agent alone would not have. */
  readers: number;
};

export type Range = [low: number, high: number];
export type Savings = {
  /** Why there is no estimate. Empty if there is one. */
  problem: string;
  /** Tokens these agents read, and how many more they would have read without context. */
  read: Usage['input'];
  tokens: Range | null;
  fresh: { read: number; saved: Range | null };
  time: { problem: string; share: Range | null };
  /** The part of the reading the benchmark saved, from its worst task to its best. */
  share: Range | null;
  source: { runs: number; models: string; passed: Arms<string> };
};

/** From the task that saved least to the one that saved most. Null if a task saved nothing, because then the benchmark shows no saving to go by. */
function range(bench: Benchmark[], what: keyof Medians): Range | null {
  const shares = bench.flatMap((b) => Object.values(b.tasks)).map((t) => 1 - t.orvyn[what] / t.plain[what]);
  return shares.length && shares.every((s) => s > 0) ? [Math.min(...shares), Math.max(...shares)] : null;
}

/** An agent that read `n` tokens after saving a share of them would have read n / (1 - share). The difference is what it saved. */
const saved = (n: number, share: Range | null): Range | null => share && [n / (1 - share[0]) - n, n / (1 - share[1]) - n];

export function savings(e: Evidence, bench = BENCHMARK): Savings {
  const total = (of: (b: Benchmark) => number) => bench.reduce((n, b) => n + of(b), 0);
  const read = e.finished.reduce((n, a) => n + a.input, 0), fresh = e.finished.reduce((n, a) => n + a.input - a.cached, 0);
  const share = range(bench, 'input');
  const problem = !share ? 'The benchmark shows no steady saving, so there is nothing to estimate from.'
    : e.finished.length < ENOUGH ? `Not enough data yet: ${e.finished.length} of the ${ENOUGH} finished agents this needs. Only agents that write code, started with Orvyn's context and reported their tokens count.` : '';
  return {
    problem, read, share, tokens: problem ? null : saved(read, share),
    fresh: { read: fresh, saved: problem ? null : saved(fresh, range(bench, 'fresh')) },
    time: { problem: TIME_PROBLEM, share: TIME_PROBLEM ? null : range(bench, 'seconds') },
    source: {
      runs: total((b) => b.runs.plain + b.runs.orvyn),
      models: [...new Set(bench.map((b) => `${b.provider === 'claude' ? 'Claude' : 'Codex'} ${b.model[0].toUpperCase()}${b.model.slice(1)}`))].join(' and '),
      passed: { plain: `${total((b) => b.passed.plain)} of ${total((b) => b.runs.plain)}`, orvyn: `${total((b) => b.passed.orvyn)} of ${total((b) => b.runs.orvyn)}` },
    },
  };
}
