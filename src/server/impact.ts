import { byName, shortName, type EdgeKind, type GraphEdge, type GraphNode } from '../shared/graph.ts';
import type { Affected, Impact, SymbolChange } from '../shared/impact.ts';
import { extract, gitText, type FileFacts, type Known } from './extract.ts';
import { assigned, statements } from './python.ts';

type Facts = Map<string, FileFacts>;
type Code = { commit: string; facts: Facts; wired: GraphEdge[] };

export const STEPS = 3;
const MAX_LISTED = 200;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const contract = (n: GraphNode) => [n.doc && `// ${n.doc}`, n.signature || n.name].filter(Boolean).join('\n');

/**
 * What differs between two versions of the code, symbol by symbol.
 * shortcut: a return type that is only inferred is not part of the signature, so its change counts as `body`. Ask the compiler for it if that hides real breaks.
 * shortcut: text is compared by whole lines, so two symbols on one line change together. Store offsets if that matters.
 */
function compare(repo: string, old: Code, now: Code): SymbolChange[] {
  const found: SymbolChange[] = [];
  const files = [...new Set([...old.facts.keys(), ...now.facts.keys()])].filter((f) => old.facts.get(f)?.hash !== now.facts.get(f)?.hash).sort();
  for (const file of files) {
    const [before, after] = [old, now].map((c) => {
      const nodes = new Map(c.facts.get(file)?.nodes.map((n) => [n.id, n]));
      return { nodes, lines: nodes.size ? gitText(repo, c.commit, file).split('\n') : [] };
    });
    const python = file.endsWith('.py');
    const text = (side: typeof before, n: GraphNode) => { const s = side.lines.slice(n.line - 1, n.endLine).join('\n'); return python ? statements(s).join('\n') : squash(s); };
    /** The file's private values, by name. The graph has no node for them, so a function that names a changed one counts as changed itself. */
    const hidden = (side: typeof before) => {
      const inside = new Set([...side.nodes.values()].filter((n) => n.kind !== 'file').flatMap((n) => Array.from({ length: n.endLine - n.line + 1 }, (_, i) => n.line + i)));
      const rest = side.lines.map((l, i) => (inside.has(i + 1) ? '' : l)).join('\n');
      if (python) return assigned(rest);
      return new Map(rest.split(/\n(?=[A-Za-z@])/).flatMap((s) => [...s.matchAll(/^(?:const|let|var)\s+([\w$]+)/g)].map((m) => [m[1], squash(s.replace(/\/\*[^]*?\*\/|\/\/.*$/gm, ''))])));
    };
    const [was, is] = [hidden(before), hidden(after)];
    const moved = [...new Set([...was.keys(), ...is.keys()])].filter((name) => was.get(name) !== is.get(name));
    const names = (words: string, name: string) => new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`).test(words);
    for (const id of new Set([...before.nodes.keys(), ...after.nodes.keys()])) {
      const a = before.nodes.get(id), b = after.nodes.get(id), n = (b ?? a)!;
      const add = (change: SymbolChange['change']) => found.push({ id, name: n.name, kind: n.kind, file, line: n.line, change, before: a ? contract(a) : '', after: b ? contract(b) : '' });
      if (n.kind === 'file') continue;
      if (!a || !b) { add(a ? 'removed' : 'added'); continue; }
      const same = text(before, a) === text(after, b);
      // For a type or a constant, all of it is what others see. A stored signature is cut at 300 characters.
      if (a.signature !== b.signature || a.kind !== b.kind || (!same && (['interface', 'type', 'constant'].includes(n.kind) || a.signature.length >= 300))) add('signature');
      else if (a.doc !== b.doc) add('doc');
      else if (!same || moved.some((name) => names(text(after, b), name))) add('body');
    }
  }
  // A changed method is reported by itself, not as its whole class too.
  return found.filter((c) => c.kind !== 'class' || c.change !== 'body' || !found.some((m) => m.id.startsWith(`${c.id}.`)));
}

/** Everything that depends on these symbols, nearest first. */
function dependents(changes: SymbolChange[], codes: Code[], edited: Set<string>): Affected[] {
  const nodes = new Map<string, GraphNode>(), into = new Map<string, GraphEdge[]>();
  const add = (e: GraphEdge) => { if (e.to && e.kind !== 'imports') into.set(e.to, [...into.get(e.to) ?? [], e]); };
  for (const { facts } of codes) for (const f of facts.values()) {
    for (const n of f.nodes) nodes.set(n.id, n);
    f.edges.forEach(add);
  }
  for (const { wired } of codes) wired.forEach(add); // last, so a proven link is found first
  const start = changes.filter((c) => c.change !== 'added');
  const found = new Map<string, Affected>();
  const origin = new Set(start.map((c) => c.id));
  let front: { id: string; via: string; link?: EdgeKind }[] = start.map((c) => ({ id: c.id, via: c.name }));
  for (let steps = 1; steps <= STEPS && front.length; steps++) {
    const next: typeof front = [];
    for (const { id, via, link: before } of front) for (const e of into.get(id) ?? []) {
      const n = nodes.get(e.from);
      if (!n || found.has(n.id) || (origin.has(n.id) && steps > 1)) continue;
      const link = before ?? (byName(e.kind) ? e.kind : undefined);
      found.set(n.id, { id: n.id, name: n.name, kind: n.kind, file: n.file, line: n.line, steps, via, edited: edited.has(n.id), ...(link && { link }) });
      next.push({ id: n.id, via, link });
    }
    front = next;
  }
  return [...found.values()];
}

/** Predicts what a change could affect, and what landed meanwhile that it relies on. Reads only from Git. */
export function predict(o: { repo: string; base: string; target: string; head: string }): Impact {
  // shortcut: reads the whole landed code again for each change, about 11 s for 2,400 files. Start from the stored graph if that is too slow.
  const first = extract({ repo: o.repo, commit: o.target, known: null });
  const landed: Facts = new Map(Object.entries(first.changed));
  const known = Object.fromEntries([...landed].map(([p, f]): [string, Known] => [p, { hash: f.hash, deps: f.deps, global: f.global, wires: f.wires }]));
  const at = (commit: string): Code => {
    if (commit === o.target) return { commit, facts: landed, wired: first.wired };
    const { changed, removed, wired } = extract({ repo: o.repo, commit, known });
    const facts = new Map([...landed, ...Object.entries(changed)]);
    for (const p of removed) facts.delete(p);
    return { commit, facts, wired };
  };
  const [base, target, head] = [at(o.base), at(o.target), at(o.head)];

  const own = compare(o.repo, base, head), edited = new Set(own.map((c) => c.id));
  const all = dependents(own, [target, head], edited);
  const names = new Set(own.filter((c) => c.change !== 'added' && c.kind !== 'test').map((c) => shortName(c.name)));
  const lost = new Map([...landed.values(), ...head.facts.values()].flatMap((f) => f.edges).filter((e) => !e.to && e.kind !== 'imports' && names.has(/([\w$]+)\W*$/.exec(e.text)?.[1] ?? '')).map((e) => [`${e.file}:${e.line} ${e.text}`, { text: e.text, file: e.file, line: e.line }]));

  const since = compare(o.repo, base, target).filter((c) => c.kind !== 'test' && c.change !== 'added');
  const mine = dependents(since, [head], edited).filter((a) => a.edited);
  const used = new Set(mine.map((a) => a.via));
  return {
    target: o.target, problem: '',
    changes: own.filter((c) => c.kind !== 'test').slice(0, MAX_LISTED),
    affected: all.filter((a) => a.kind !== 'test').slice(0, MAX_LISTED),
    tests: all.filter((a) => a.kind === 'test').slice(0, MAX_LISTED),
    uncertain: [...lost.values()].slice(0, MAX_LISTED),
    relies: { changes: since.filter((c) => used.has(c.name)), affected: mine },
  };
}
