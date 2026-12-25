import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { byName, shortName, type EdgeKind, type GraphEdge, type GraphNode, type Wire } from '../shared/graph.ts';
import { isContract, type Affected, type Break, type Impact, type Overlap, type SymbolChange, type Use } from '../shared/impact.ts';
import { extract, git, gitText, type FileFacts, type Parsed } from './extract.ts';
import { handMade, isRemoved, readFolder } from './folder.ts';
import { openGraph, storedFacts } from './graph.ts';
import { assigned, statements } from './python.ts';
import { newErrors, type Code } from './typecheck.ts';
import { join } from './wires.ts';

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
      const add = (change: SymbolChange['change']) => found.push({ id, name: n.name, kind: n.kind, file, line: n.line, change, before: a ? contract(a) : '', after: b ? contract(b) : '', ...a && { oldLines: [a.line, a.endLine] }, ...b && { newLines: [b.line, b.endLine] } });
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

/** Everything that depends on these symbols, nearest first. It also counts the direct uses of each. Code found in the first of `codes` is described as it is there. */
function dependents(changes: SymbolChange[], codes: Pick<Code, 'facts' | 'wired'>[], edited: Set<string>): Affected[] {
  const nodes = new Map<string, GraphNode>(), into = new Map<string, GraphEdge[]>();
  const add = (e: GraphEdge) => { if (e.to && e.kind !== 'imports') into.set(e.to, [...into.get(e.to) ?? [], e]); };
  for (const { facts } of codes) for (const f of facts.values()) {
    for (const n of f.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    f.edges.forEach(add);
  }
  for (const { wired } of codes) wired.forEach(add); // last, so a proven link is found first
  for (const c of changes) c.used = new Set((into.get(c.id) ?? []).map((e) => e.from).filter((id) => nodes.has(id) && !edited.has(id))).size;
  // Those that can break something go first, so whatever several changes reach is listed under the worst.
  const start = changes.filter((c) => c.change !== 'added').sort((a, b) => Number(breaking(b)) - Number(breaking(a)));
  const breaks = new Set(start.filter(breaking).map((c) => c.id));
  const found = new Map<string, Affected>();
  const origin = new Set(start.map((c) => c.id));
  let front: { id: string; via: string; link?: EdgeKind }[] = start.map((c) => ({ id: c.id, via: c.name }));
  for (let steps = 1; steps <= STEPS && front.length; steps++) {
    const next: typeof front = [];
    for (const { id, via, link: before } of front) for (const e of into.get(id) ?? []) {
      const n = nodes.get(e.from);
      if (!n || found.has(n.id) || (origin.has(n.id) && steps > 1)) continue;
      const link = before ?? (byName(e.kind) ? e.kind : undefined);
      found.set(n.id, { id: n.id, name: n.name, kind: n.kind, file: n.file, line: n.line, steps, via, edited: edited.has(n.id), risk: steps === 1 && breaks.has(id) && e.kind !== 'listens' ? 'break' : 'behavior', ...steps === 1 && { usedAt: e.line }, ...(link && { link }) });
      next.push({ id: n.id, via, link });
    }
    front = next;
  }
  return [...found.values()];
}

/** Reads commits of one repository, each as what differs from the stored graph, if there is one in the file `graph`. */
function reader(repo: string, graph?: string) {
  const parsed: Parsed = new Map(), read = new Map<string, Code>(), folder = readFolder(repo);
  let known: Record<string, FileFacts> | null = null;
  if (graph) { const db = openGraph(graph); try { known = storedFacts(db, repo); } finally { db.close(); } }
  return (commit: string): Code => {
    if (!read.has(commit)) {
      const { changed, removed, wired, code } = extract({ repo, commit, known, parsed, folder });
      const gone = new Set(removed), facts = { ...known, ...changed };
      known ??= facts;
      const all: Facts = new Map(Object.entries(facts).filter(([p]) => !gone.has(p)).sort(([a], [b]) => (a < b ? -1 : 1)));
      const kept = <T extends GraphEdge>(edges: T[]) => (folder.remove.length ? edges.filter((e) => !isRemoved(folder, e.from, e.to)) : edges);
      if (folder.remove.length) for (const [p, f] of all) all.set(p, { ...f, edges: kept(f.edges) });
      const node = (id: string) => all.get(id.split('#')[0])?.nodes.find((n) => n.id === id);
      read.set(commit, { commit, code, facts: all, wired: [...kept(wired), ...handMade(folder, node)] });
    }
    return read.get(commit)!;
  };
}

/**
 * Routes that answered the requests in `users` before and do not now, though the code behind them may still be there:
 * its address, method or prefix changed. A handler that is gone itself is in `known` already.
 */
function lostRoutes(old: Code, now: Code, users: Code, known: SymbolChange[]) {
  const wires = (c: Code, role: Wire['role']) => [...c.facts.values()].flatMap((f) => f.wires).filter((w) => w.role === role);
  const asked = wires(users, 'request');
  const answered = (c: Code) => join([...wires(c, 'route'), ...asked]);
  const still = new Set(answered(now).map((e) => `${e.from} ${e.text}`)), removed = new Set(known.filter((c) => c.change === 'removed').map((c) => c.id));
  const wired = answered(old).filter((e) => !still.has(`${e.from} ${e.text}`) && !removed.has(e.to!)).map((e) => ({ ...e, to: `${e.toFile}#${e.text}`, handler: e.to }));
  const changes = [...new Map(wired.map((e): [string, SymbolChange] => [e.to, { id: e.to, name: e.text, kind: 'function', file: e.toFile!, line: old.facts.get(e.toFile!)?.nodes.find((n) => n.id === e.handler)?.line ?? 1, change: 'removed', before: `Answered by ${e.handler!.split('#')[1] ?? e.toFile}`, after: '' }])).values()];
  return { changes, wired, facts: new Map() as Facts };
}

/** The last name in `a.b.name`. */
const called = (text: string) => /([\w$]+)\W*$/.exec(text)?.[1];

/** Predicts what a change could affect, and what landed meanwhile that it relies on. Reads only from Git. */
export function predict(o: { repo: string; base: string; target: string; head: string; graph?: string }): Impact {
  const at = reader(o.repo, o.graph);
  const [base, target, head] = [at(o.base), at(o.target), at(o.head)], landed = target.facts;

  const compared = compare(o.repo, base, head), edited = new Set(compared.map((c) => c.id));
  const moved = lostRoutes(base, head, head, compared), own = [...compared, ...moved.changes];
  const all = dependents(own, [head, target, moved], edited);
  const names = new Set(own.filter((c) => c.change !== 'added' && c.kind !== 'test').map((c) => shortName(c.name)));
  const lost = new Map([...landed.values(), ...head.facts.values()].flatMap((f) => f.edges).filter((e) => !e.to && e.kind !== 'imports' && names.has(called(e.text) ?? '')).map((e) => [`${e.file}:${e.line} ${e.text}`, { text: e.text, file: e.file, line: e.line }]));

  const meanwhile = compare(o.repo, base, target), arrived = new Set(meanwhile.map((c) => c.id));
  const news = meanwhile.filter((c) => c.kind !== 'test' && c.change !== 'added');
  const theirs = lostRoutes(base, target, head, news), since = [...news, ...theirs.changes];
  const mine = dependents(since, [head, theirs], edited).filter((a) => a.edited);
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
    affected: all.filter((a) => a.kind !== 'test').slice(0, MAX_LISTED).map((a) => (arrived.has(a.id) ? { ...a, arrived: true } : a)),
    tests: all.filter((a) => a.kind === 'test').slice(0, MAX_LISTED),
    uncertain: [...lost.values()].slice(0, MAX_LISTED),
    relies: { changes: since.filter((c) => used.has(c.name)), affected: mine },
  };
}

type Work = { agent: string; base: string; head: string };

/** Where the edits between two versions, `own`, use any of these symbols. An edit of the symbol itself counts too. */
function usesIn(old: Code, now: Code, own: SymbolChange[], ids: Set<string>): Use[] {
  const found = own.filter((c) => ids.has(c.id)).map((c): Use => ({ id: c.id, how: 'edits', text: c.name, file: c.file, line: c.line }));
  for (const [file, { hash, edges }] of now.facts) {
    const before = old.facts.get(file);
    if (before?.hash === hash) continue;
    const link = (e: GraphEdge) => `${e.from} ${e.to} ${e.text}`;
    const had = new Set([...before?.edges ?? [], ...old.wired].map(link));
    // The top level of a file is no symbol, so there only a new link shows that it was edited.
    for (const e of [...edges, ...now.wired.filter((w) => w.file === file)]) if (e.kind !== 'imports' && (!had.has(link(e)) || own.some((c) => c.id === e.from || c.id.startsWith(`${e.from}.`)))) {
      for (const id of ids) if (e.to ? e.to === id || (e.kind === 'requests' && `${e.toFile}#${e.text}` === id) : called(e.text) === shortName(id.slice(id.indexOf('#') + 1))) found.push({ id, how: e.to ? 'uses' : 'may use', text: e.text, file, line: e.line, ...(byName(e.kind) && { link: e.kind }) });
    }
  }
  return found;
}

/** Where each agent's own unlanded edits use any of these symbols. */
export function uses(o: { repo: string; ids: string[]; work: Work[]; graph?: string }): Record<string, Use[]> {
  const at = reader(o.repo, o.graph), ids = new Set(o.ids);
  return Object.fromEntries(o.work.map(({ agent, base, head }) => [agent, usesIn(at(base), at(head), compare(o.repo, at(base), at(head)), ids)]));
}

/** A file before and after an agent's edits, as Git's names for its content. */
type Edit = { was: string; is: string };
const absent = (blob: string) => /^0+$/.test(blob);

function editsOf(repo: string, base: string, head: string) {
  const parts = git(repo, ['diff-tree', '-r', '-z', '--no-renames', '--no-abbrev', base, head]).toString().split('\0'), found = new Map<string, Edit>();
  for (let i = 0; i + 1 < parts.length; i += 2) { const [from, to, was, is] = parts[i].slice(1).split(' '); if (from !== '160000' && to !== '160000') found.set(parts[i + 1], { was, is }); }
  return found;
}

/** Git's own merge of one file. `line` is where it first fails, 0 if it cannot say. */
function mergeFile(mine: Buffer, base: Buffer, theirs: Buffer): { text: Buffer; line?: number } {
  const dir = mkdtempSync(joinPath(tmpdir(), 'orvyn-merge-'));
  try {
    [mine, base, theirs].forEach((text, i) => writeFileSync(joinPath(dir, String(i)), text));
    const { status, stdout, error } = spawnSync('git', ['merge-file', '-p', '0', '1', '2'], { cwd: dir, maxBuffer: 1024 * 1024 * 1024 });
    if (error) throw error;
    return status === 0 ? { text: stdout } : { text: stdout, line: stdout.toString().split('\n').findIndex((l) => l.startsWith('<<<<<<<')) + 1 };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The line where Git cannot join two agents' edits of a file, 0 if there is no one line, or nothing if it can. */
function clash(repo: string, target: string, path: string, a: Edit, b: Edit): number | undefined {
  if (absent(a.is) || absent(b.is)) return absent(a.is) && absent(b.is) ? undefined : 0;
  const text = (blob: string) => (absent(blob) ? Buffer.alloc(0) : git(repo, ['cat-file', 'blob', blob]));
  if (a.was === b.was) return mergeFile(text(a.is), text(a.was), text(b.is)).line;
  // They started from different versions, so each first gets the landed one. An edit that fails there is no matter between the two.
  const landed = git(repo, ['ls-tree', '-z', target, '--', path]).toString().split(/\s/)[2], now = landed ? text(landed) : Buffer.alloc(0);
  const [x, y] = [a, b].map((e) => mergeFile(text(e.is), text(e.was), now));
  return x.line === undefined && y.line === undefined ? mergeFile(x.text, now, y.text).line : undefined;
}

/** Where unlanded edits of two agents meet. Each is compared with its own start, so what landed is nobody's edit. A link made only by a name does not count. */
export function collide(o: { repo: string; target: string; work: Work[]; graph?: string }): Overlap[] {
  const at = reader(o.repo, o.graph);
  const all = o.work.map((w) => ({ ...w, own: compare(o.repo, at(w.base), at(w.head)), files: editsOf(o.repo, w.base, w.head) }));
  const contract = new Set(all.flatMap((w) => w.own.filter(isContract).map((c) => c.id)));
  const used = new Map(all.map((w) => [w.agent, usesIn(at(w.base), at(w.head), w.own, contract).filter((u) => u.how === 'uses' && (!u.link || u.link === 'by-hand'))]));
  const place = (x: { file: string; line: number }) => `${x.file}:${x.line}`;
  return all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => {
    const alike = (file: string) => a.files.get(file)?.is === b.files.get(file)?.is;
    const both = a.own.flatMap((c): Overlap[] => {
      const d = b.own.find((x) => x.id === c.id);
      return d && !alike(c.file) && !(c.change === 'removed' && d.change === 'removed') ? [{ agents: [a.agent, b.agent], how: 'edit', id: c.id, name: c.name, at: [place(c), place(d)] }] : [];
    });
    const edited = new Set(both.map((x) => x.id)), files = new Set(both.map((x) => x.id.slice(0, x.id.indexOf('#'))));
    const relies = [[a, b], [b, a]].flatMap(([x, y]) => y.own.filter((c) => isContract(c) && !edited.has(c.id)).flatMap((c): Overlap[] => {
      const u = used.get(x.agent)!.find((e) => e.id === c.id);
      return u ? [{ agents: [x.agent, y.agent], how: 'uses', id: c.id, name: c.name, at: [place(u), place(c)], change: c.change }] : [];
    }));
    const lines = [...a.files].flatMap(([path, edit]): Overlap[] => {
      const other = b.files.get(path);
      const line = other && !files.has(path) && !alike(path) ? clash(o.repo, o.target, path, edit, other) : undefined;
      if (line === undefined) return [];
      const where = line ? `${path}:${line}` : path;
      return [{ agents: [a.agent, b.agent], how: 'lines', id: path, name: path, at: [where, where] }];
    });
    return [...both, ...relies, ...lines].slice(0, MAX_LISTED);
  }));
}
