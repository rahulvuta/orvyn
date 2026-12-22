import { parentPort, workerData } from 'node:worker_threads';
import { extract, type Known } from './extract.ts';
import { openGraph, wordsOf } from './graph.ts';

// Runs as a worker, so reading a large repository never holds up the service. The whole update is saved at once or not at all.

/** Raise this when the same code would give a different graph, so stored graphs are made again. */
const VERSION = 3;

parentPort!.postMessage('loaded');
const { file, repo, commit, full } = workerData as { file: string; repo: string; commit: string; full: boolean };
const db = openGraph(file);
const state = db.prepare('SELECT version FROM graph_state WHERE project = ?').get(repo) as { version: number } | undefined;
const known = full || state?.version !== VERSION ? null : Object.fromEntries((db.prepare('SELECT path, hash, deps, global, wires FROM graph_files WHERE project = ?').all(repo) as { path: string; hash: string; deps: string; global: number; wires: string }[])
  .map((f): [string, Known] => [f.path, { hash: f.hash, deps: f.deps, global: !!f.global, wires: JSON.parse(f.wires) }]));

let last = 0;
const { total, changed, removed, wired } = extract({ repo, commit, known }, (p) => {
  if (Date.now() - last > 100) { last = Date.now(); parentPort!.postMessage(p); }
});

const forget = ['DELETE FROM graph_search WHERE rowid IN (SELECT n FROM graph_nodes WHERE project = ? AND file = ?)', 'DELETE FROM graph_nodes WHERE project = ? AND file = ?', 'DELETE FROM graph_edges WHERE project = ? AND file = ?', 'DELETE FROM graph_files WHERE project = ? AND path = ?'].map((s) => db.prepare(s));
const addFile = db.prepare('INSERT INTO graph_files (project, path, hash, deps, global, wires) VALUES (?, ?, ?, ?, ?, ?)');
const addNode = db.prepare('INSERT INTO graph_nodes (project, id, file, kind, name, line, end_line, signature, doc, exported) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const addWords = db.prepare('INSERT INTO graph_search (rowid, name, path, signature, doc) VALUES (?, ?, ?, ?, ?)');
const addEdge = db.prepare('INSERT INTO graph_edges VALUES (?, ?, ?, ?, ?, ?, ?, ?)');

db.exec('BEGIN IMMEDIATE');
const stored = db.prepare('SELECT path FROM graph_files WHERE project = ?').all(repo) as { path: string }[];
for (const path of known ? [...removed, ...Object.keys(changed)] : stored.map((f) => f.path)) for (const s of forget) s.run(repo, path);
for (const [path, f] of Object.entries(changed)) {
  addFile.run(repo, path, f.hash, f.deps, Number(f.global), JSON.stringify(f.wires));
  for (const n of f.nodes) {
    const { lastInsertRowid } = addNode.run(repo, n.id, n.file, n.kind, n.name, n.line, n.endLine, n.signature, n.doc, Number(n.exported));
    addWords.run(lastInsertRowid, wordsOf(n.name), wordsOf(n.file), wordsOf(n.signature), n.doc);
  }
  for (const e of f.edges) addEdge.run(repo, e.from, e.to, e.toFile, e.kind, e.text, e.file, e.line);
}
// One changed file can link two others, so these are all made again.
db.prepare("DELETE FROM graph_edges WHERE project = ? AND kind IN ('requests', 'listens')").run(repo);
for (const e of wired) addEdge.run(repo, e.from, e.to, e.toFile, e.kind, e.text, e.file, e.line);
const { unresolved } = db.prepare('SELECT count(*) AS unresolved FROM graph_edges WHERE project = ? AND to_id IS NULL').get(repo) as { unresolved: number };
db.prepare('INSERT INTO graph_state VALUES (?, ?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET revision = excluded.revision, version = excluded.version, files = excluded.files, unresolved = excluded.unresolved').run(repo, commit, VERSION, total, unresolved);
db.exec('COMMIT');
db.close();
