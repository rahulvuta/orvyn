/** A test that failed, or a place the compiler rejects. */
export type Failure = { name: string; error: string };

const MAX_ERROR = 1200, MAX_ALL = 5000, MAX_NAMES = 30;

/** An error without the test runner's own part of the call stack. */
function short(error: string) {
  const lines = error.replace(/\s+$/, '').split('\n');
  const stack = lines.findIndex((l) => /^\s+(at |❯ )/.test(l));
  if (stack < 0) return lines.join('\n');
  const rest = lines.slice(stack);
  const own = rest.filter((l) => /^\s+(at |❯ )/.test(l) && !/node:|node_modules|<anonymous>\)/.test(l)).slice(0, 3).map((l) => l.replace(/ \{$/, ''));
  return [...lines.slice(0, stack), ...own, ...rest.filter((l) => /^\s*\[(cause|errors)\]:/.test(l))].join('\n');
}

const all = (text: string, pattern: RegExp, read: (m: string[]) => Failure | null) => [...text.matchAll(pattern)].flatMap((m) => read(m) ?? []);

/** Each reads what one tool prints, and finds nothing in the output of another. */
const FORMATS: ((out: string) => Failure[])[] = [
  // node --test
  (out) => all(out.slice(out.lastIndexOf('✖ failing tests:') + 1), /^test at (.+)\n✖ (.+?)(?: \([\d.]+ms\))?\n([^]*?)(?=^test at |(?![^]))/gm, ([, at, name, error]) => ({ name: `${name} (${at})`, error: short(error) })),
  // node --test --test-reporter=tap
  (out) => all(out, /^( *)not ok \d+ - (.+)\n\1  ---\n([^]*?)\n\1  \.\.\.$/gm, ([, indent, name, body]) => {
    if (/ # (TODO|SKIP)\b/i.test(name) || /failureType: 'subtestsFailed'/.test(body)) return null;
    const key = (k: string) => new RegExp(`^${indent}  ${k}: (?:\\|-\\n((?:${indent}    .*\\n?|\\s*\\n)*)|(.*))`, 'm').exec(body);
    const [error, stack, at] = [key('error'), key('stack'), key('location')];
    return { name: at ? `${name} (${at[2].replace(/^'|'$/g, '')})` : name, error: short(`${(error?.[1] ?? error?.[2] ?? '').trimEnd()}\n${(stack?.[1] ?? '').replace(/^\s*(?=\S)/gm, '    at ')}`) };
  }),
  // Vitest. Tests with the same error share one.
  (out) => all(out, /((?:^ FAIL  .+\n)+)([^]*?)(?=^⎯{5}|^ FAIL  )/gm, ([, names, error]) => ({ name: names.trim().split(/\n? FAIL  |^FAIL  /).filter(Boolean).join(', '), error: short(error) })),
  // Jest
  (out) => all(out, /^  ● (?!Console$)(.+)\n\n([^]*?)(?=^  ● |^Test Suites: |^ ?(?:PASS|FAIL) |(?![^]))/gm, ([, name, error]) => ({ name, error: short(error) })),
  // pytest
  (out) => all(out, /^_{3,} (.+?) _{3,}\n([^]*?)(?=^_{3,} |^={3,})/gm, ([, name, body]) => {
    const facts = body.split(/^-+ Captured /m)[0].split('\n').filter((l) => /^(E  |>  |\S+:\d+: )/.test(l));
    return { name, error: facts.length ? facts.join('\n') : body.trimEnd() };
  }),
  // tsc
  (out) => all(out, /^(\S.*?)\((\d+),\d+\): (error TS\d+: .+(?:\n +.+)*)/gm, ([, file, line, error]) => ({ name: `${file}:${line}`, error })),
];

/** What failed, from the output of a check. Empty if that cannot be told for sure. */
export function failures(output: string): Failure[] {
  const found = FORMATS.flatMap((f) => f(output));
  // The file did not even load, and the reason stands somewhere else.
  if (found.some((f) => !f.error.trim() || /^\s*'?test failed'?$/.test(f.error))) return [];
  return [...new Map(found.map((f) => [f.name, f])).values()];
}

/** A test's name without its line, which moves when code is merged. */
export const place = (name: string) => name.replace(/:\d+(:\d+)?\)?$/, '');

/** A test's name alone, without the file that `place` leaves behind it. */
export const bare = (name: string) => name.replace(/ \([^()]*$/, '');

/** Paths as the agent has them, not as they are where Orvyn tested. */
export const asTheAgentSees = (text: string) => text.replace(/(file:\/\/)?\/\S*?\/worktrees\/(integration|preview)-\w+\//g, '');

/** The failures in as few words as an agent needs. `known` fail without its change, too. Empty if `found` is. */
export function report(found: Failure[], known: string[] = []): string {
  const before = new Set(known.map(place));
  const own = found.filter((f) => !before.has(place(f.name))), old = found.length - own.length;
  const shown: string[] = [];
  let size = 0;
  for (const { name, error } of own) {
    const text = `${name}\n${error.length > MAX_ERROR ? `${error.slice(0, MAX_ERROR)}\n[cut]` : error}`;
    if (shown.length && size + text.length > MAX_ALL) break;
    shown.push(text);
    size += text.length;
  }
  const more = own.slice(shown.length).map((f) => f.name);
  return asTheAgentSees([
    ...shown,
    more.length ? `${more.length} more fail:\n${more.slice(0, MAX_NAMES).join('\n')}${more.length > MAX_NAMES ? '\n...' : ''}` : '',
    old ? `${old} more fail in the landed code without your change, too.` : '',
  ].filter(Boolean).join('\n\n'));
}
