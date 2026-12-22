import { DatabaseSync } from 'node:sqlite';
import { askPredictor, startJob, type Job } from './workers.ts';
import { byName, type FileUsers, type EdgeKind, type Found, type GraphNode, type GraphStatus, type Link, type NodeDetails, type NodeKind, type View, type ViewEdge, type ViewNode } from '../shared/graph.ts';
import type { Impact } from '../shared/impact.ts';
import { tidyPath, type TaskSpec, type Ties } from '../shared/plan.ts';
import { UserError, type Engine } from './engine.ts';
import type { FileFacts, Progress } from './extract.ts';
import { markOf, readFolder } from './folder.ts';
import type { Route } from './http.ts';
import { git, target } from './worktrees.ts';

type Row = Record<string, any>;

const MAX_SHOWN = 80, MAX_FILES = 1500;
const MAX_LINKS = 200;
const KINDS: NodeKind[] = ['file', 'function', 'class', 'interface', 'type', 'constant', 'test'];

/** Raise this when the same code would give a different graph, so stored graphs are made again. */
export const VERSION = 4;

/** What the stored graph holds about each file, as `extract` gave it. Null if there is none that still counts. */
export function storedFacts(db: DatabaseSync, project: string): Record<string, FileFacts> | null {
  db.exec('BEGIN'); // the indexer may be writing
  try {
    const all = (sql: string) => db.prepare(sql).all(project) as Row[];
    if (all('SELECT version FROM graph_state WHERE project = ?')[0]?.version !== VERSION) return null;
    const facts: Record<string, FileFacts> = {};
    for (const f of all('SELECT * FROM graph_files WHERE project = ? ORDER BY path')) facts[f.path] = { hash: f.hash, deps: f.deps, global: !!f.global, wires: JSON.parse(f.wires), nodes: [], edges: [] };
    for (const n of all('SELECT * FROM graph_nodes WHERE project = ? ORDER BY n')) facts[n.file].nodes.push(toNode(n));
    for (const e of [...all("SELECT * FROM graph_edges WHERE project = ? AND kind NOT IN ('requests', 'listens', 'by-hand') ORDER BY rowid"), ...all("SELECT * FROM graph_removed WHERE project = ? AND kind NOT IN ('requests', 'listens')")]) facts[e.file].edges.push({ from: e.from_id, to: e.to_id, toFile: e.to_file, kind: e.kind, text: e.text, file: e.file, line: e.line });
    return facts;
  } finally { db.exec('COMMIT'); }
}

/** The graph can always be made again from Git, so it has its own file, which the worker writes without holding up the service. */
export function openGraph(file: string) {
  const db = new DatabaseSync(file, { timeout: 10_000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS graph_state (project TEXT PRIMARY KEY, revision TEXT NOT NULL, version INTEGER NOT NULL, files INTEGER NOT NULL, unresolved INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS graph_files (project TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, deps TEXT NOT NULL, global INTEGER NOT NULL, wires TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (project, path));
    CREATE TABLE IF NOT EXISTS graph_nodes (
      n INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, file TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      line INTEGER NOT NULL, end_line INTEGER NOT NULL, signature TEXT NOT NULL, doc TEXT NOT NULL, exported INTEGER NOT NULL, UNIQUE (project, id)
    );
    CREATE INDEX IF NOT EXISTS graph_nodes_by_file ON graph_nodes(project, file);
    CREATE TABLE IF NOT EXISTS graph_edges (project TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT, to_file TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS graph_edges_from ON graph_edges(project, from_id);
    CREATE INDEX IF NOT EXISTS graph_edges_to ON graph_edges(project, to_id);
    CREATE INDEX IF NOT EXISTS graph_edges_file ON graph_edges(project, file);
    CREATE INDEX IF NOT EXISTS graph_edges_to_file ON graph_edges(project, to_file);
    CREATE TABLE IF NOT EXISTS graph_removed (project TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT, to_file TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS graph_search USING fts5(name, path, signature, doc, tokenize = 'porter unicode61');
  `);
  // Made by an earlier version of Orvyn.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('graph_files') WHERE name = 'wires'").get()) db.exec("ALTER TABLE graph_files ADD COLUMN wires TEXT NOT NULL DEFAULT '[]'");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('graph_state') WHERE name = 'folder'").get()) db.exec("ALTER TABLE graph_state ADD COLUMN folder TEXT NOT NULL DEFAULT ''");
  return db;
}

/** `cartTotal` is found by "cart", by "total" and by itself. */
export const wordsOf = (s: string) => s.replace(/[A-Za-z0-9_$]+/g, (w) => { const parts = w.replace(/([a-z0-9])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$3 $2').replace(/_/g, ' '); return parts === w ? w : `${w} ${parts}`; });

const toNode = (r: Row): GraphNode => ({ id: r.id, file: r.file, kind: r.kind, name: r.name, line: r.line, endLine: r.end_line, signature: r.signature, doc: r.doc, exported: !!r.exported });

/** The map of the landed code. It is read from Git at one commit, so unlanded work cannot enter it. */
export class Graph {
  private engine: Engine;
  readonly file: string;
  private db: DatabaseSync;
  private job: Job | null = null;
  /** The repository the worker is reading. */
  private reading: string | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private line: Promise<unknown> = Promise.resolve();
  private asked: Job | null = null;
  private full = false;
  private closed = false;
  private now: GraphStatus = { state: 'none', revision: null, files: 0, unresolved: 0, detail: '' };
  private overview: { revision: string; files: Row[]; pairs: Row[] } | null = null;

  /** Make this after the queue: both want to know when a project opens. */
  constructor(o: { engine: Engine; file: string }) {
    this.engine = o.engine; this.file = o.file; this.db = openGraph(o.file);
    const before = o.engine.onProject;
    o.engine.onProject = () => { before(); void this.refresh(); };
    o.engine.subscribe((m) => { if (m.kind === 'event' && m.event.type === 'change' && m.event.data.state === 'landed') void this.refresh(); });
    void this.refresh();
  }

  status() { return this.now; }

  /** Brings the graph up to the landed code. Costs a few Git lookups when nothing changed. Never fails: the status says what went wrong. */
  async refresh(full = false): Promise<GraphStatus> {
    this.again = true;
    this.full ||= full;
    if (this.reading && this.reading !== this.engine.project()?.path) void this.job?.stop();
    this.running ??= this.run().finally(() => { this.running = null; });
    await this.running;
    return this.now;
  }

  private async run() {
    while (this.again && !this.closed) {
      this.again = false;
      const repo = this.engine.project()?.path;
      if (!repo) { this.now = { state: 'none', revision: null, files: 0, unresolved: 0, detail: '' }; continue; }
      const full = this.full;
      this.full = false;
      try {
        const { commit } = await target(repo);
        if (this.closed) return;
        const { revision, folder } = this.load(repo);
        if (full || revision !== commit || folder !== markOf(readFolder(repo))) { await this.index(repo, commit, full); this.overview = null; }
        if (this.closed || this.again) continue;
        const s = this.load(repo);
        this.now = { revision: s.revision, files: s.files, unresolved: s.unresolved, state: s.files ? 'ready' : 'unsupported', detail: s.files ? '' : 'This repository has no code the graph can read.' };
      } catch (e) {
        if (!this.closed) this.now = { ...this.load(repo), state: 'failed', detail: (e as Error).message };
      }
    }
  }

  private load(repo: string) {
    const s = this.db.prepare('SELECT revision, files, unresolved, folder FROM graph_state WHERE project = ?').get(repo) as Row | undefined;
    return { revision: (s?.revision ?? null) as string | null, files: (s?.files ?? 0) as number, unresolved: (s?.unresolved ?? 0) as number, folder: (s?.folder ?? '') as string };
  }

  private index(repo: string, commit: string, full: boolean) {
    this.now = { ...this.load(repo), state: 'indexing', detail: 'Reading the code' };
    this.reading = repo;
    this.job = startJob<Progress>(new URL('./indexer.ts', import.meta.url), { file: this.file, repo, commit, full }, (p) => { this.now = { ...this.now, detail: `Reading ${p.done} of ${p.total} files: ${p.file}` }; });
    return this.job.done.finally(() => { this.job = null; this.reading = null; });
  }

  /**
   * What the difference between two commits could affect in the landed code.
   * shortcut: one at a time for all agents, since each loads the whole repository. Let two run at once if agents wait long for each other.
   */
  predict(base: string, head: string): Promise<Impact> {
    const next = this.line.then(async () => {
      const repo = this.engine.project()!.path, { commit } = await target(repo);
      if (this.closed) throw new UserError('Orvyn is closing.');
      const { job, answer } = askPredictor('predict', { repo, base, target: commit, head, graph: this.file });
      this.asked = job;
      return await answer.finally(() => { this.asked = null; }) as Impact;
    });
    this.line = next.catch(() => {});
    return next;
  }

  async close() {
    this.closed = true;
    this.db.close();
    await Promise.all([this.job?.stop(), this.asked?.stop()]);
  }

  // --- reading ---

  /** The open project and the commit its graph describes. Everything read inside `work` belongs to that commit. */
  read<T>(work: (project: string, revision: string, all: (sql: string, ...values: (string | number)[]) => Row[]) => T): T {
    const project = this.engine.project()?.path;
    if (!project) throw new UserError('Open a repository first.');
    const outer = !this.db.isTransaction;
    if (outer) this.db.exec('BEGIN');
    try {
      const { revision, files } = this.load(project);
      if (!revision || !files) throw new UserError(this.now.state === 'indexing' ? 'The code graph is still being built.' : this.now.detail || 'There is no code graph yet.');
      return work(project, revision, (sql, ...values) => this.db.prepare(sql).all(...values) as Row[]);
    } finally { if (outer) this.db.exec('COMMIT'); }
  }

  /** Lines of a file as they are at a commit. */
  async source(revision: string, file: string, from = 1, to = Infinity) {
    const text = await git(this.engine.project()!.path, ['show', `${revision}:${file}`]);
    return text.split('\n').slice(from - 1, to).join('\n');
  }

  search(text: string, o: { kind?: NodeKind; limit?: number; tests?: boolean } = {}): Found {
    return this.read((project, revision, all) => {
      const words = [...new Set((wordsOf(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []))].slice(0, 60);
      if (!words.length) return { revision, nodes: [] };
      const rows = all(`SELECT g.* FROM graph_search s JOIN graph_nodes g ON g.n = s.rowid
        WHERE graph_search MATCH ? AND g.project = ? AND (? = '' OR g.kind = ?) AND (? OR g.kind <> 'test')
        ORDER BY g.name = ? COLLATE NOCASE DESC, g.kind = 'test', bm25(graph_search, 10, 4, 2, 1), g.id LIMIT ?`,
      words.map((w) => `"${w}"*`).join(' OR '), project, o.kind ?? '', o.kind ?? '', o.tests === false ? 0 : 1, text.trim(), o.limit ?? 20);
      return { revision, nodes: rows.map(toNode) };
    });
  }

  /** Finds a node by id, or by a name only one node has. */
  find(id: string): GraphNode {
    return this.read((project, _, all) => {
      const [exact] = all('SELECT * FROM graph_nodes WHERE project = ? AND id = ?', project, id);
      if (exact) return toNode(exact);
      const named = all('SELECT * FROM graph_nodes WHERE project = ? AND name = ? ORDER BY id LIMIT 20', project, id);
      if (named.length === 1) return toNode(named[0]);
      throw new UserError(named.length ? `Several have that name. Use one of: ${named.map((n) => n.id).join(', ')}` : `"${id}" is not in the code graph.`);
    });
  }

  users(files: string[]): FileUsers {
    return this.read((project, _, all) => {
      const wanted = JSON.stringify(files), list = '(SELECT value FROM json_each(?))';
      return {
        known: all(`SELECT path FROM graph_files WHERE project = ? AND path IN ${list}`, project, wanted).map((r) => r.path),
        users: all(`SELECT file, count(*) AS ties FROM graph_edges WHERE project = ? AND to_file IN ${list} AND file NOT IN ${list} GROUP BY file ORDER BY ties DESC, file LIMIT 60`, project, wanted, wanted).map((r) => ({ file: r.file, ties: r.ties })),
      };
    });
  }

  /** Which tasks of a plan name files whose code uses that of another's, in the landed code. Tasks that name the same file are left to the caller. */
  ties(tasks: Pick<TaskSpec, 'id' | 'files'>[]): Ties {
    return this.read((project, _, all) => {
      const paths = all('SELECT path FROM graph_files WHERE project = ? ORDER BY path', project).map((r) => r.path as string);
      const owners = new Map<string, Set<string>>();
      const unknown = tasks.flatMap(({ id, files }) => {
        const missing = files.filter((f) => {
          const at = tidyPath(f), found = paths.filter((p) => p === at || p.startsWith(`${at}/`));
          for (const p of found) owners.set(p, (owners.get(p) ?? new Set()).add(id));
          return !found.length;
        });
        return missing.length || !files.length ? [{ id, files: missing }] : [];
      });
      const wanted = JSON.stringify([...owners.keys()]), list = '(SELECT value FROM json_each(?))';
      const pairs = new Map<string, { a: string; b: string; uses: Map<string, Set<string>>; named: number }>();
      // What is called says most, an import by itself least.
      for (const e of all(`SELECT DISTINCT file, to_file, to_id, kind FROM graph_edges WHERE project = ? AND file <> to_file AND file IN ${list} AND to_file IN ${list} ORDER BY kind = 'imports', kind = 'uses-type', file, to_file, to_id`, project, wanted, wanted)) {
        const name = String(e.to_id).split('#')[1];
        for (const b of owners.get(e.file)!) for (const a of owners.get(e.to_file)!) if (a !== b) {
          const p = pairs.get(`${a} ${b}`) ?? { a, b, uses: new Map<string, Set<string>>(), named: 0 };
          pairs.set(`${a} ${b}`, p);
          if (e.kind === 'imports' && p.named) continue;
          if (e.kind !== 'imports') p.named++;
          const files = `${e.file}\0${e.to_file}`;
          p.uses.set(files, (p.uses.get(files) ?? new Set()).add(e.kind === 'imports' ? '' : name + byName(e.kind)));
        }
      }
      // Files that use each other are one tie, in the direction with more uses.
      const ties = [...pairs.values()].filter((p) => { const back = pairs.get(`${p.b} ${p.a}`); return !back || p.named > back.named || (p.named === back.named && p.a < p.b); })
        .map(({ a, b, uses }) => {
          const all = [...uses].map(([files, names]) => { const [from, to] = files.split('\0'), few = [...names].slice(0, 3).join(', '); return few ? `${from} uses ${few}${names.size > 3 ? ` and ${names.size - 3} more` : ''} in ${to}` : `${from} imports ${to}`; });
          return { a, b, why: all.slice(0, 2).join('; ') + (all.length > 2 ? `; and ${all.length - 2} more files` : '') };
        });
      return { ties, unknown, problem: '' };
    });
  }

  links(id: string, limit = MAX_LINKS): Link[] {
    return this.read((project, _, all) => (['in', 'out'] as const).flatMap((direction) => {
      const [mine, other] = direction === 'in' ? ['to_id', 'from_id'] : ['from_id', 'to_id'];
      return all(`SELECT g.*, e.kind AS edge, e.text, e.file AS at_file, e.line AS at_line, e.to_id FROM graph_edges e LEFT JOIN graph_nodes g ON g.project = e.project AND g.id = e.${other}
        WHERE e.project = ? AND e.${mine} = ? ORDER BY e.kind, e.file, e.line LIMIT ?`, project, id, limit)
        .map((r): Link => ({ direction, kind: r.edge, resolved: r.to_id !== null, node: r.id ? toNode(r) : null, text: r.text, file: r.at_file, line: r.at_line }));
    }));
  }

  declares(file: string): GraphNode[] {
    return this.read((project, _, all) => all("SELECT * FROM graph_nodes WHERE project = ? AND file = ? AND kind <> 'file' ORDER BY line, id", project, file).map(toNode));
  }

  /** The boxes and lines to draw: folders until they are opened, or one node with what touches it. */
  view(o: { open: string[]; focus?: string; kind?: NodeKind; /** Every file by itself, not grouped in folders. */ files?: boolean }): View {
    return this.read((project, revision, all) => {
      const wanted = o.kind && o.kind !== 'file' ? o.kind : undefined;
      const nodes = new Map<string, ViewNode>();
      const edges = new Map<string, ViewEdge>();
      const connect = (from: string, to: string, kind: EdgeKind, count: number) => {
        if (from === to || !nodes.has(from) || !nodes.has(to)) return;
        const e = edges.get(`${from}\0${to}`) ?? { from, to, kinds: [], count: 0 };
        if (!e.kinds.includes(kind)) e.kinds.push(kind);
        e.count += count;
        edges.set(`${from}\0${to}`, e);
      };
      const box = (n: GraphNode): ViewNode => ({ id: n.id, kind: n.kind, name: n.name, path: n.file, line: n.line, files: 0, unresolved: 0 });
      let total: number;

      if (o.focus) {
        const center = this.find(o.focus);
        const links = this.links(center.id, 1000).filter((l) => !wanted || l.node?.kind === wanted);
        const end = (l: Link) => (l.node ? box(l.node) : { id: `?${l.text}`, kind: 'unresolved' as const, name: l.text, path: l.file, line: l.line, files: 0, unresolved: 1 });
        const around = new Map(links.map((l) => [end(l).id, end(l)]));
        total = around.size + 1;
        for (const n of [box(center), ...around.values()].slice(0, MAX_SHOWN)) nodes.set(n.id, n);
        for (const l of links) { const other = end(l).id; if (l.direction === 'in') connect(other, center.id, l.kind, 1); else connect(center.id, other, l.kind, 1); }
        return { revision, nodes: [...nodes.values()], edges: [...edges.values()], total };
      }

      if (this.overview?.revision !== revision || this.overview.files[0]?.project !== project) this.overview = {
        revision,
        files: all(`SELECT f.project, f.path, (SELECT count(*) FROM graph_edges e WHERE e.project = f.project AND e.file = f.path AND e.to_id IS NULL) AS unresolved,
          (SELECT group_concat(DISTINCT kind) FROM graph_nodes n WHERE n.project = f.project AND n.file = f.path) AS kinds FROM graph_files f WHERE f.project = ? ORDER BY f.path`, project),
        pairs: all('SELECT file, to_file, kind, count(*) AS count FROM graph_edges WHERE project = ? AND to_file IS NOT NULL AND to_file <> file GROUP BY 1, 2, 3', project),
      };
      const files = this.overview.files.filter((f) => !wanted || f.kinds.split(',').includes(wanted));
      const open = new Set(o.open);
      const inside = new Map<string, Set<string>>();
      const steps = (path: string) => { const parts = path.split('/'); return parts.map((_, i) => parts.slice(0, i + 1).join('/') + (i < parts.length - 1 ? '/' : '')); };
      for (const f of files) { let parent = ''; for (const s of steps(f.path)) { inside.set(parent, (inside.get(parent) ?? new Set()).add(s)); parent = s; } }
      // A folder holding only one folder is not worth a click.
      const shownAs = (path: string) => o.files ? (open.has(path) ? undefined : path) : steps(path).find((s) => !open.has(s) && !(inside.get(s)?.size === 1 && [...inside.get(s)!][0].endsWith('/')));

      const boxes = new Map<string, ViewNode>();
      const opened: string[] = [];
      for (const f of files) {
        const id = shownAs(f.path);
        if (!id) { opened.push(f.path); continue; }
        const isFile = id === f.path;
        const parent = isFile ? id.slice(0, id.lastIndexOf('/') + 1) : id;
        const n = boxes.get(id) ?? { id, kind: isFile ? 'file' : 'folder', name: isFile ? id.slice(parent.length) : id.replace(/\/$/, '').split('/').at(-1)!, path: id, line: 1, files: 0, unresolved: 0 };
        n.files++; n.unresolved += f.unresolved;
        boxes.set(id, n);
      }
      for (const file of opened) for (const n of this.declares(file)) if (!wanted || n.kind === wanted) boxes.set(n.id, box(n));
      total = boxes.size;
      const rank = (n: ViewNode) => (n.kind === 'folder' ? 0 : n.kind === 'file' ? 1 : 2);
      for (const n of [...boxes.values()].sort((a, b) => rank(b) - rank(a) || (a.id < b.id ? -1 : 1)).slice(0, o.files ? MAX_FILES : MAX_SHOWN)) nodes.set(n.id, n);

      const isOpen = new Set(opened);
      for (const p of this.overview.pairs) if (!isOpen.has(p.file) && !isOpen.has(p.to_file)) connect(shownAs(p.file) ?? '', shownAs(p.to_file) ?? '', p.kind, p.count);
      const seen = new Set<string>();
      for (const file of opened) for (const e of all('SELECT rowid, * FROM graph_edges WHERE project = ? AND (file = ? OR to_file = ?)', project, file, file)) {
        if (seen.has(e.rowid)) continue;
        seen.add(e.rowid);
        const from = isOpen.has(e.file) ? e.from_id : shownAs(e.file);
        if (e.to_id === null) { const n = nodes.get(from); if (n) n.unresolved++; } else connect(from, isOpen.has(e.to_file) ? e.to_id : shownAs(e.to_file), e.kind, 1);
      }
      return { revision, nodes: [...nodes.values()], edges: [...edges.values()], total };
    });
  }

  routes: Route = async (method, [area, action], b) => {
    if (area !== 'graph') return;
    if (method === 'GET' && !action) return this.now;
    if (method !== 'POST') return;
    const text = (v: unknown) => { if (typeof v !== 'string' || !v) throw new UserError('Say what to look for.'); return v; };
    const kind = KINDS.find((k) => k === b.kind);
    if (action === 'refresh' || action === 'rebuild') { void this.refresh(action === 'rebuild'); return this.now; }
    if (action === 'search') return queryGraph(this, { search: text(b.search), kind, limit: 40 });
    if (action === 'users') return this.users(Array.isArray(b.files) ? b.files.filter((x) => typeof x === 'string').slice(0, 200) : []);
    if (action === 'node') return queryGraph(this, { id: text(b.id) });
    if (action === 'view') return this.view({ open: Array.isArray(b.open) ? b.open.filter((x) => typeof x === 'string') : [], focus: b.focus ? text(b.focus) : undefined, kind, files: b.files === true });
  };
}

/** Finds code by words, or describes one node: where it is, its source, and what it touches in both directions. */
export function queryGraph(graph: Graph, q: { search: string; kind?: NodeKind; limit?: number }): Promise<Found>;
export function queryGraph(graph: Graph, q: { id: string }): Promise<NodeDetails>;
export async function queryGraph(graph: Graph, q: { search?: string; id?: string; kind?: NodeKind; limit?: number }): Promise<Found | NodeDetails> {
  if (q.id === undefined) return graph.search(q.search ?? '', { kind: q.kind, limit: Math.min(q.limit ?? 20, 100) });
  const found = graph.read((project, revision, all) => {
    const node = graph.find(q.id!);
    const links = graph.links(node.id);
    const [{ n }] = all('SELECT (SELECT count(*) FROM graph_edges WHERE project = ? AND from_id = ?) + (SELECT count(*) FROM graph_edges WHERE project = ? AND to_id = ?) AS n', project, node.id, project, node.id);
    return { revision, node, links, more: n - links.length, declares: node.kind === 'file' ? graph.declares(node.file) : [] };
  });
  return { ...found, source: await graph.source(found.revision, found.node.file, found.node.line, Math.min(found.node.endLine, found.node.line + 199)) };
}
