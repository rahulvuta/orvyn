import type { GraphEdge, GraphNode } from '../shared/graph.ts';
import type { Affected, Break, Impact, SymbolChange, Use } from '../shared/impact.ts';
import { extract, gitText, type FileFacts, type Known } from './extract.ts';
import { newErrors, type Code } from './typecheck.ts';

type Facts = Map<string, FileFacts>;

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
    const text = (side: typeof before, n: GraphNode) => squash(side.lines.slice(n.line - 1, n.endLine).join('\n'));
    /** The file's private values, by name. The graph has no node for them, so a function that names a changed one counts as changed itself. */
    const hidden = (side: typeof before) => {
      const inside = new Set([...side.nodes.values()].filter((n) => n.kind !== 'file').flatMap((n) => Array.from({ length: n.endLine - n.line + 1 }, (_, i) => n.line + i)));
      const rest = side.lines.map((l, i) => (inside.has(i + 1) ? '' : l)).join('\n');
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

const breaking = (c: SymbolChange) => c.change === 'removed' || c.change === 'signature';

/** Everything that depends on these symbols, nearest first. Code found in the first of `codes` is described as it is there. */
function dependents(changes: SymbolChange[], codes: Facts[], edited: Set<string>): Affected[] {
  const nodes = new Map<string, GraphNode>(), into = new Map<string, GraphEdge[]>();
  for (const facts of codes) for (const f of facts.values()) {
    for (const n of f.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of f.edges) if (e.to && e.kind !== 'imports') into.set(e.to, [...into.get(e.to) ?? [], e]);
  }
  // Those that can break something go first, so whatever several changes reach is listed under the worst.
  const start = changes.filter((c) => c.change !== 'added').sort((a, b) => Number(breaking(b)) - Number(breaking(a)));
  const breaks = new Set(start.filter(breaking).map((c) => c.id));
  const found = new Map<string, Affected>();
  const origin = new Set(start.map((c) => c.id));
  let front = start.map((c) => ({ id: c.id, via: c.name }));
  for (let steps = 1; steps <= STEPS && front.length; steps++) {
    const next: typeof front = [];
    for (const { id, via } of front) for (const e of into.get(id) ?? []) {
      const n = nodes.get(e.from);
      if (!n || found.has(n.id) || (origin.has(n.id) && steps > 1)) continue;
      found.set(n.id, { id: n.id, name: n.name, kind: n.kind, file: n.file, line: n.line, steps, via, edited: edited.has(n.id), risk: steps === 1 && breaks.has(id) ? 'break' : 'behavior', ...steps === 1 && { usedAt: e.line } });
      next.push({ id: n.id, via });
    }
    front = next;
  }
  return [...found.values()];
}

/** Reads commits of one repository. After the first, only what differs from it is read again. */
function reader(repo: string, first: string) {
  // shortcut: reads the whole landed code again for each change, about 11 s for 2,400 files. Start from the stored graph if that is too slow.
  const { changed, project } = extract({ repo, commit: first, known: null });
  const start: Code = { commit: first, facts: new Map(Object.entries(changed)), project };
  const known = Object.fromEntries([...start.facts].map(([p, f]): [string, Known] => [p, { hash: f.hash, deps: f.deps, global: f.global, wires: f.wires }]));
  return (commit: string): Code => {
    if (commit === first) return start;
    const { changed, removed, project } = extract({ repo, commit, known });
    const facts = new Map([...start.facts, ...Object.entries(changed)]);
    for (const p of removed) facts.delete(p);
    return { commit, facts, project };
  };
}

/** The last name in `a.b.name`. */
const called = (text: string) => /([\w$]+)\W*$/.exec(text)?.[1];

/** Predicts what a change could affect, and what landed meanwhile that it relies on. Reads only from Git. */
export function predict(o: { repo: string; base: string; target: string; head: string }): Impact {
  const at = reader(o.repo, o.target);
  const [base, target, head] = [at(o.base), at(o.target), at(o.head)], landed = target.facts;

  const own = compare(o.repo, base, head), edited = new Set(own.map((c) => c.id));
  const all = dependents(own, [head.facts, landed], edited);
  const names = new Set(own.filter((c) => c.change !== 'added' && c.kind !== 'test').map((c) => called(c.name)));
  const lost = new Map([...landed.values(), ...head.facts.values()].flatMap((f) => f.edges).filter((e) => !e.to && e.kind !== 'imports' && names.has(called(e.text))).map((e) => [`${e.file}:${e.line} ${e.text}`, { text: e.text, file: e.file, line: e.line }]));

  const since = compare(o.repo, base, target).filter((c) => c.kind !== 'test' && c.change !== 'added');
  const mine = dependents(since, [head.facts], edited).filter((a) => a.edited);
  const used = new Set(mine.map((a) => a.via));

  const touched = new Set([...head.facts].filter(([f, x]) => base.facts.get(f)?.hash !== x.hash).map(([f]) => f));
  // Whoever imports from a file that lost something, too: passing a name on is no use of it in the graph.
  const gone = new Set([...own.filter((c) => c.change === 'removed').map((c) => c.file), ...[...base.facts.keys()].filter((f) => !head.facts.has(f))]);
  const importers = [...base.facts].filter(([, x]) => x.edges.some((e) => e.kind === 'imports' && gone.has(e.toFile ?? ''))).map(([f]) => f);
  const others = [...new Set([...all.map((a) => a.file), ...importers])].filter((f) => !touched.has(f));
  let breaks: Break[] | undefined;
  try { breaks = newErrors(o.repo, base, head, [...others, ...touched]); } catch { /* the rest of the prediction stands without it */ }
  return {
    target: o.target, problem: '', breaks,
    changes: own.filter((c) => c.kind !== 'test').slice(0, MAX_LISTED),
    affected: all.filter((a) => a.kind !== 'test').slice(0, MAX_LISTED),
    tests: all.filter((a) => a.kind === 'test').slice(0, MAX_LISTED),
    uncertain: [...lost.values()].slice(0, MAX_LISTED),
    relies: { changes: since.filter((c) => used.has(c.name)), affected: mine },
  };
}

/** Where each agent's own unlanded edits use any of these symbols. An edit of the symbol itself counts too. */
export function uses(o: { repo: string; ids: string[]; work: { agent: string; base: string; head: string }[] }): Record<string, Use[]> {
  const at = reader(o.repo, o.work[0].base), ids = new Set(o.ids);
  return Object.fromEntries(o.work.map(({ agent, base, head }) => {
    const [old, now] = [at(base), at(head)];
    const own = compare(o.repo, old, now);
    const found = own.filter((c) => ids.has(c.id)).map((c): Use => ({ id: c.id, how: 'edits', text: c.name, file: c.file, line: c.line }));
    for (const [file, { hash, edges }] of now.facts) {
      const before = old.facts.get(file);
      if (before?.hash === hash) continue;
      const link = (e: GraphEdge) => `${e.from} ${e.to} ${e.text}`;
      const had = new Set(before?.edges.map(link));
      // The top level of a file is no symbol, so there only a new link shows that it was edited.
      for (const e of edges) if (e.kind !== 'imports' && (!had.has(link(e)) || own.some((c) => c.id === e.from || c.id.startsWith(`${e.from}.`)))) {
        for (const id of ids) if (e.to ? e.to === id : called(e.text) === called(id)) found.push({ id, how: e.to ? 'uses' : 'may use', text: e.text, file, line: e.line });
      }
    }
    return [agent, found];
  }));
}
