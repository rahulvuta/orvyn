import { parentPort, workerData } from 'node:worker_threads';
import { extract } from './extract.ts';
import { handMade, isRemoved, markOf, readFolder } from './folder.ts';
import { openGraph, storedFacts, wordsOf, VERSION } from './graph.ts';

// Runs as a worker, so reading a large repository never holds up the service. The whole update is saved at once or not at all.

parentPort!.postMessage('loaded');
const { file, repo, commit, full } = workerData as { file: string; repo: string; commit: string; full: boolean };
const db = openGraph(file);
const folder = readFolder(repo);
const known = full ? null : storedFacts(db, repo);

let last = 0;
const { total, changed, removed, wired } = extract({ repo, commit, known, folder }, (p) => {
  if (Date.now() - last > 100) { last = Date.now(); parentPort!.postMessage(p); }
});

const forget = ['DELETE FROM graph_search WHERE rowid IN (SELECT n FROM graph_nodes WHERE project = ? AND file = ?)', 'DELETE FROM graph_nodes WHERE project = ? AND file = ?', 'DELETE FROM graph_edges WHERE project = ? AND file = ?', 'DELETE FROM graph_files WHERE project = ? AND path = ?'].map((s) => db.prepare(s));
const addFile = db.prepare('INSERT INTO graph_files (project, path, hash, deps, global, wires) VALUES (?, ?, ?, ?, ?, ?)');
const addNode = db.prepare('INSERT INTO graph_nodes (project, id, file, kind, name, line, end_line, signature, doc, exported) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const addWords = db.prepare('INSERT INTO graph_search (rowid, name, path, signature, doc) VALUES (?, ?, ?, ?, ?)');
const addEdge = db.prepare('INSERT INTO graph_edges VALUES (?, ?, ?, ?, ?, ?, ?, ?)');

db.exec('BEGIN IMMEDIATE');
// What the user removed is only set aside, so that it is back when they change their mind.
db.prepare('INSERT INTO graph_edges SELECT * FROM graph_removed WHERE project = ?').run(repo);
db.prepare('DELETE FROM graph_removed WHERE project = ?').run(repo);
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
db.prepare("DELETE FROM graph_edges WHERE project = ? AND kind IN ('requests', 'listens', 'by-hand')").run(repo);
for (const e of wired) addEdge.run(repo, e.from, e.to, e.toFile, e.kind, e.text, e.file, e.line);
if (folder.remove.length) for (const e of db.prepare('SELECT rowid, from_id, to_id FROM graph_edges WHERE project = ? AND to_id IS NOT NULL').all(repo) as { rowid: number; from_id: string; to_id: string }[]) if (isRemoved(folder, e.from_id, e.to_id)) {
  db.prepare('INSERT INTO graph_removed SELECT * FROM graph_edges WHERE rowid = ?').run(e.rowid);
  db.prepare('DELETE FROM graph_edges WHERE rowid = ?').run(e.rowid);
}
const node = db.prepare('SELECT file, line FROM graph_nodes WHERE project = ? AND id = ?');
for (const e of handMade(folder, (id) => node.get(repo, id) as { file: string; line: number } | undefined)) addEdge.run(repo, e.from, e.to, e.toFile, e.kind, e.text, e.file, e.line);
const { unresolved } = db.prepare('SELECT count(*) AS unresolved FROM graph_edges WHERE project = ? AND to_id IS NULL').get(repo) as { unresolved: number };
db.prepare('INSERT INTO graph_state (project, revision, version, files, unresolved, folder) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET revision = excluded.revision, version = excluded.version, files = excluded.files, unresolved = excluded.unresolved, folder = excluded.folder').run(repo, commit, VERSION, total, unresolved, markOf(folder));
db.exec('COMMIT');
db.close();
