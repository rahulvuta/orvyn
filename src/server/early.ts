import { posix } from 'node:path';

/** Runs some of the test files of a check, just as the check would. `runs` tells whether the check runs a file at all. */
export type Early = { runs(path: string): boolean; command(files: string[]): string };

/** Plain words and quoted text. Anything the shell would act on is not one. */
const WORD = /(?:[^\s'"`$\\;&|<>(){}#!~]|'[^']*'|"[^"`$\\]*")+/g;
const plain = (word: string) => word.replace(/'([^']*)'|"([^"]*)"/g, (_, a, b) => a ?? b);
const quote = (path: string) => { const p = path.startsWith('-') ? `./${path}` : path; return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`; };

/** Flags followed by their value as a word of its own. */
const VALUE = /^(-[rckmnpow]|--(import|require|loader|experimental-loader|env-file|conditions|test-reporter|test-reporter-destination|test-concurrency|test-timeout|config|root|dir|project|pool|environment|reporter|maxWorkers|testTimeout|testEnvironment|rootdir|tb|maxfail|durations))$/;
/** Flags without one. A word after any other flag could be its value or a file, so then there is no early run. */
const SWITCH = /^(-[ivqsx]+|--(test|test-only|test-force-exit|experimental-[\w-]+|enable-source-maps|no-[\w-]+|ci|runInBand|silent|verbose|passWithNoTests|globals|run|strict-markers|strict-config))$/;

const inside = (path: string, given: string) => { const g = given.replace(/^\.\//, '').replace(/\/$/, ''); return g === '.' || path === g || path.startsWith(`${g}/`); };
const JS_TEST = /[.\-_](test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/;

type Runner = { start: RegExp; test: RegExp; /** Whether a word of the command that is no flag stands for this file. */ fits(path: string, given: string): boolean; build(start: string, flags: string, files: string): string };
const RUNNERS: Runner[] = [
  // Without files, Node looks for these names.
  { start: /^node(?= )/, test: /(^|\/)(test\/.*|test|test-[^/]*|[^/]*[.\-_]test)\.[cm]?[jt]s$/, fits: (p, g) => posix.matchesGlob(p, g.replace(/^\.\//, '')), build: (s, flags, files) => `${s} ${flags} ${files}` },
  // Files go first in the others, so that no flag takes one for its value.
  { start: /^(npx )?vitest run(?= |$)/, test: JS_TEST, fits: (p, g) => p.includes(g.replace(/^\.\//, '')), build: (s, flags, files) => `${s} ${files} ${flags}` },
  { start: /^(npx )?jest(?= |$)/, test: JS_TEST, fits: (p, g) => { try { return new RegExp(g, 'i').test(`/${p}`); } catch { return false; } }, build: (s, flags, files) => `${s} --runTestsByPath ${files} ${flags}` },
  { start: /^(python3? -m )?pytest(?= |$)/, test: /(^|\/)(test_[^/]*|[^/]*_test)\.py$/, fits: inside, build: (s, flags, files) => `${s} ${files} ${flags}` },
];

/** The folders pytest is told to look in. Null if its settings say more than this can follow. */
function pythonFolders(read: (file: string) => string): string[] | null {
  const settings = ['pytest.ini', 'pyproject.toml', 'tox.ini', 'setup.cfg'].map(read).join('\n');
  if (/python_files|norecursedirs|--ignore|--deselect/.test(settings) || /collect_ignore/.test(read('conftest.py'))) return null;
  const at = /^\s*testpaths\s*=\s*(\[[^\]]*\]|.*)/m.exec(settings);
  if (!at) return [];
  return at[1].match(/[\w./-]+/g);
}

/**
 * How to run only some test files of a check command. Null unless that is sure: `node --test`, `vitest run`, `jest` or `pytest`,
 * directly or as a script in package.json, with nothing the shell would act on. `read` gives a file at the root, or ''.
 * shortcut: what the settings of vitest and jest leave out is left to them. Other wrappers, such as `uv run` or `cross-env`, get no early run. Add them here if projects need them.
 */
export function earlyRun(command: string, read: (file: string) => string): Early | null {
  let before = '', script = false, text = command.trim();
  let words: string[] = [];
  for (let depth = 0; ; depth++) {
    if (depth > 3 || text.replace(WORD, '').trim()) return null;
    words = text.match(WORD) ?? [];
    // `env`, `-u NAME` and `NAME=value` in front stay as they are.
    const env = /^(env )?((-u \w+|\w+=[^\s'"]*) )*/.exec(words.join(' '))![0];
    before += env;
    words = words.slice(env.split(' ').length - 1);
    const [tool, verb, ...rest] = words;
    if (!['npm', 'pnpm', 'yarn'].includes(tool)) break;
    const run = verb === 'run' || (tool === 'npm' && verb === 'run-script');
    const name = run ? rest.shift() : verb === 't' ? 'test' : verb;
    if (!name || (tool === 'npm' && !run && name !== 'test') || (rest.length && (tool !== 'npm' || rest.shift() !== '--'))) return null;
    let scripts: Record<string, string>;
    try { scripts = JSON.parse(read('package.json')).scripts ?? {}; } catch { return null; }
    if (typeof scripts[name] !== 'string' || scripts[`pre${name}`]) return null;
    text = [scripts[name], ...rest].join(' ');
    script = true;
  }
  const line = words.join(' ');
  const runner = RUNNERS.find((r) => r.start.test(line));
  if (!runner) return null;
  let start = runner.start.exec(line)![0];
  const flags: string[] = [], given: string[] = [];
  let last = '';
  for (const word of words.slice(start.split(' ').length)) {
    if (word.startsWith('-')) { flags.push(word); last = word; continue; }
    if (VALUE.test(last)) flags.push(word);
    // The shell reads `**` without quotes as `*`.
    else if (!last || SWITCH.test(last) || last.includes('=')) given.push(plain(word).replaceAll('**', /['"]/.test(word) ? '**' : '*'));
    else return null;
    last = '';
  }
  if (start === 'node' && !flags.includes('--test')) return null;
  if (start.endsWith('pytest') && !given.length) {
    const folders = pythonFolders(read);
    if (!folders) return null;
    given.push(...folders);
  }
  // A script finds the programs in node_modules by itself.
  if (script && /^(vitest|jest)/.test(start)) start = `npx --no-install ${start}`;
  return {
    // Node runs whatever file it is given, and the others only what looks like a test.
    runs: (path) => (given.length ? given.some((g) => runner.fits(path, g)) && (start === 'node' || runner.test.test(path)) : runner.test.test(path)),
    command: (files) => (before + runner.build(start, flags.join(' '), files.map(quote).join(' '))).trim(),
  };
}
