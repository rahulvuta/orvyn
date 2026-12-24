import { isAbsolute, normalize, relative } from 'node:path';

const READ = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'nl', 'grep', 'rg', 'pwd', 'echo', 'true', 'sed', 'find', 'git']);
const GIT = new Set(['status', 'diff', 'log', 'show', 'ls-files', 'grep', 'blame']);
const CHECKS = [/^npm (test|run typecheck)( |$)/, /^npx tsc( |$)/, /^node --test( |$)/, /^node (--version|-v)$/];
/** Options that make a reading command write or start something. */
const UNSAFE = /^(-o|--output|--pre|--hostname-bin|--exec|--open-files|--ext-diff|--textconv|--compress-program|-exec|-execdir|-ok|-okdir|-delete|-f?print0?f|-fls|-O)/;

/** Splits a shell line into simple commands. Null when it uses anything whose effect is not plain to see. */
function split(line: string): string[][] | null {
  const all: string[][] = [[]];
  let word: string | null = null;
  const end = () => { if (word !== null) all.at(-1)!.push(word); word = null; };
  const plain = line.replace(/(?<=\s)(2>&1|[12]?>\s?\/dev\/null)(?=\s|$|[|;&)])/g, ' ');
  for (let i = 0; i < plain.length; i++) {
    const c = plain[i];
    if (c === "'" || c === '"') {
      const to = plain.indexOf(c, i + 1);
      if (to < 0) return null;
      const inside = plain.slice(i + 1, to);
      if (c === '"' && /[$`\\]/.test(inside)) return null;
      word = (word ?? '') + inside; i = to;
    } else if (c === '\n' || c === ';' || c === '|') { end(); if (plain[i + 1] === c && c === '|') i++; all.push([]); }
    else if (c === '&') { if (plain[i + 1] !== '&') return null; end(); i++; all.push([]); }
    else if (/\s/.test(c)) end();
    else if (/[$`\\<>(){}#~!]/.test(c)) return null;
    else word = (word ?? '') + c;
  }
  end();
  return all.filter((w) => w.length);
}

/**
 * The benchmark runs without anyone to ask, so this answers instead: agents may read inside their worktree and run its
 * checks, nothing else. It would rather decline something harmless than allow something it does not understand.
 */
export function allowed(line: string, cwd: string): boolean {
  const command = line.trim().replaceAll('$?', '0'); // only a number, and agents like to print it
  const wrapped = /^\S*\/(?:zsh|bash|sh) -l?c (?:'([^']*)'|"([^"\\$`]*)"|(\S+))$/.exec(command);
  const commands = split(wrapped ? wrapped[1] ?? wrapped[2] ?? wrapped[3] : command);
  if (!commands?.length) return false;
  const inside = (word: string) => {
    for (const part of [word, word.slice(word.indexOf('=') + 1), word.replace(/^-\w/, '')]) {
      const path = isAbsolute(part) ? relative(cwd, part) : normalize(part);
      if (path.split('/')[0] === '..' || isAbsolute(path)) return false;
    }
    return true;
  };
  return commands.every(([name, ...args]) => {
    if (name === 'cd') return args.length === 1 && inside(args[0]);
    if (!args.every(inside)) return false;
    if (CHECKS.some((c) => c.test([name, ...args].join(' ')))) return !args.some((a) => /^(--import|--require|-r|--loader|--outFile|--outDir|--build|-b|--script-shell|--prefix|--test-reporter)/.test(a));
    if (!READ.has(name) || args.some((a) => UNSAFE.test(a))) return false;
    if (name === 'git') return GIT.has(args[0]);
    if (name === 'sed') return args[0] === '-n' && /^[\d,$]+p(;[\d,$]+p)*$/.test(args[1] ?? '') && !args.slice(2).some((a) => a.startsWith('-'));
    return true;
  });
}
