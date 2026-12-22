import { shortName } from '../shared/graph.ts';
import type { Impact, SymbolChange } from '../shared/impact.ts';
import type { DiffFile, DiffLine } from './diff.ts';

/** Part of a file's diff. 2 may break other code and 0 is routine. Everything between, such as what the graph cannot judge, is 1. */
export type Part = { level: 0 | 1 | 2; why: string[]; lines: DiffLine[] };
export type RiskFile = DiffFile & { level: Part['level']; /** Riskiest first, otherwise as in the file. */ parts: Part[] };

/** Code nobody else relies on. What Orvyn does know about it, such as a test helper that others use, still counts. */
const ROUTINE = /\.(md|rst|adoc)$|(^|\/)(tests?|__tests__)\/|[._-](test|spec)\.\w+$|(^|\/)test_[^/]*\.py$|(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum|bun\.lockb?|(yarn|poetry|uv|Pipfile|Cargo|Gemfile|composer)\.lock)$/i;
/** Lines that change nothing by themselves: empty ones, comments and imports of names. */
const QUIET = /^\s*($|\/\/|\/\*|\*(\s|\/|$)|import\s[^'"]*\sfrom\s|from\s+\S+\s+import\s)/;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function split(lines: DiffLine[]): DiffLine[][] {
  const parts: DiffLine[][] = [];
  for (const l of lines) if (l.kind === '@' || !parts.length) parts.push([l]); else parts.at(-1)!.push(l);
  return parts;
}

/**
 * Sorts a diff by what the prediction says it could break. A part is routine only if each changed line in it is known to be.
 * Null if there is no prediction to go by, or one from an earlier version, which does not say enough.
 */
export function byRisk(files: DiffFile[], impact: Impact | null): RiskFile[] | null {
  if (!impact || impact.problem || impact.changes.some((c) => c.used === undefined)) return null;
  const { changes, breaks = [], uncertain } = impact;
  const sorted = files.map((file) => ({
    file, from: file.lines.find((l) => l.kind === 'note' && l.text.startsWith('rename from '))?.text.slice(12) ?? file.path,
    parts: split(file.lines).map((lines): Part => ({ level: 1, why: [], lines })),
  }));
  const say = (part: Part, level: Part['level'], why: string) => { part.level = Math.max(part.level, level) as Part['level']; if (!part.why.includes(why)) part.why.push(why); };

  // What the compiler rejects: right there if the diff shows it, or else at the code that causes it.
  const rejected = new Map<string, number>();
  const shown = (c: SymbolChange) => sorted.some((s) => s.file.path === c.file || s.from === c.file);
  /** Something may break and the diff does not show where it comes from, so nothing counts as routine. */
  let lost = changes.some((c) => c.used! > 0 && !shown(c));
  for (const b of breaks) {
    const part = sorted.find((s) => s.file.path === b.file)?.parts.find((p) => p.lines.some((l) => l.new === b.line));
    const via = [...impact.affected, ...impact.tests].find((a) => a.id === b.id)?.via;
    if (part) say(part, 2, `The compiler rejects ${b.id.split('#')[1] ?? 'this'}`);
    else if (via) rejected.set(via, (rejected.get(via) ?? 0) + 1);
    else lost = true;
  }

  lost ||= [...rejected.keys()].some((name) => !changes.some((c) => c.name === name && shown(c)));

  const danger = (c: SymbolChange): [Part['level'], string] => {
    const no = rejected.get(c.name), used = c.used!, calls = uncertain.filter((u) => shortName(u.text) === shortName(c.name)).length;
    if (no) return [2, `${c.name}: the compiler rejects ${plural(no, 'place')}`];
    if (used && c.change !== 'added') return c.change === 'body' || c.change === 'doc' ? [c.change === 'doc' ? 2 : 1, `${c.name}: ${plural(used, 'place')} may behave differently`] : [2, `${c.name}: ${plural(used, 'place')} may break`];
    return calls && c.change !== 'added' ? [1, `${c.name}: ${plural(calls, 'call')} may lead here`] : [0, ''];
  };

  const size = ([a, b]: [number, number]) => b - a;
  for (const { file, from, parts } of sorted) {
    const own = changes.filter((c) => c.file === file.path || c.file === from);
    /** The innermost changed symbol that a line is in. */
    const owner = (l: DiffLine) => {
      const side = l.kind === '-' ? 'oldLines' : 'newLines', n = l.kind === '-' ? l.old! : l.new!;
      return own.filter((c) => c[side] && c[side][0] <= n && n <= c[side][1] && (side === 'newLines' ? c.file === file.path : c.file === from)).sort((a, b) => size(a[side]!) - size(b[side]!))[0];
    };
    const changed = (p: Part) => p.lines.filter((l) => l.kind === '+' || l.kind === '-');
    const holds = new Map(parts.map((p) => [p, new Set(changed(p).map(owner))]));
    for (const c of own) {
      const [level, why] = danger(c);
      if (!level) continue;
      let at = parts.filter((p) => holds.get(p)!.has(c));
      // Only its description changed, or a private value it uses, so the nearest part stands for it.
      const side = c.newLines ? 'new' : 'old', line = (c.newLines ?? c.oldLines)?.[0] ?? c.line;
      const away = (p: Part) => Math.min(...p.lines.map((l) => (l[side] === null ? Infinity : Math.abs(l[side]! - line))));
      if (!at.length) at = [...parts].sort((a, b) => away(a) - away(b) || 0).slice(0, 1);
      for (const p of at) say(p, level, why);
    }
    const known = (p: Part) => ROUTINE.test(file.path) || p.lines.every((l) => (l.kind === '+' || l.kind === '-' ? !!owner(l) || QUIET.test(l.text) : l.kind !== 'note' || /^(new|deleted) file mode|^\\/.test(l.text)));
    for (const p of parts) if (!p.why.length && !lost && known(p)) p.level = 0;
    // The line that says a file is new or gone is no change of its own.
    if (parts.length > 1 && parts[0].level === 0 && !changed(parts[0]).length) parts[1].lines.unshift(...parts.shift()!.lines);
  }
  return sorted.map(({ file, parts }): RiskFile => ({ ...file, level: Math.max(0, ...parts.map((p) => p.level)) as Part['level'], parts: parts.toSorted((a, b) => b.level - a.level) }))
    .sort((a, b) => b.level - a.level);
}
