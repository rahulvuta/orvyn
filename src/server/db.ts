import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS projects (
      path TEXT PRIMARY KEY, setup_command TEXT NOT NULL, opened_at INTEGER NOT NULL, check_command TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(path),
      name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, task TEXT NOT NULL,
      status TEXT NOT NULL, activity TEXT NOT NULL, session TEXT,
      branch TEXT NOT NULL, base TEXT NOT NULL, worktree TEXT,
      input INTEGER, cached INTEGER, output INTEGER,
      x REAL NOT NULL, y REAL NOT NULL, bring_in TEXT,
      role TEXT NOT NULL DEFAULT 'worker', role_version INTEGER NOT NULL DEFAULT 1, role_name TEXT NOT NULL DEFAULT 'Worker', access TEXT NOT NULL DEFAULT 'write'
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL REFERENCES agents(id),
      body TEXT NOT NULL, delivered_at INTEGER,
      sender TEXT, kind TEXT, reply_to INTEGER, hops INTEGER NOT NULL DEFAULT 0, quiet INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES agents(id),
      kind TEXT NOT NULL, action TEXT NOT NULL, cwd TEXT NOT NULL, reason TEXT NOT NULL,
      state TEXT NOT NULL, decided_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL REFERENCES agents(id),
      summary TEXT NOT NULL, base TEXT NOT NULL, head TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'submitted', review TEXT NOT NULL DEFAULT 'none',
      detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS coverage (project TEXT NOT NULL, node TEXT NOT NULL, commit_id TEXT NOT NULL, tests TEXT NOT NULL, PRIMARY KEY (project, node)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL REFERENCES agents(id),
      type TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_by_agent ON events(agent, id);
    CREATE INDEX IF NOT EXISTS events_by_type ON events(type, id);
    CREATE INDEX IF NOT EXISTS events_by_tool ON events(agent, data ->> 'id') WHERE type = 'tool';
  `);
  // Data made by an earlier version of Orvyn.
  const add = (table: string, column: string, type: string) => {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  add('projects', 'check_command', "TEXT NOT NULL DEFAULT ''");
  add('agents', 'fork_source', 'TEXT');
  add('agents', 'chosen', "TEXT NOT NULL DEFAULT ''");
  add('agents', 'title', "TEXT NOT NULL DEFAULT ''");
  add('agents', 'bring_in', 'TEXT');
  add('changes', 'detail', "TEXT NOT NULL DEFAULT ''");
  add('changes', 'at', 'INTEGER NOT NULL DEFAULT 0');
  add('agents', 'role', "TEXT NOT NULL DEFAULT 'worker'");
  add('agents', 'role_version', 'INTEGER NOT NULL DEFAULT 1');
  add('agents', 'role_name', "TEXT NOT NULL DEFAULT 'Worker'");
  add('agents', 'access', "TEXT NOT NULL DEFAULT 'write'");
  add('agents', 'budget', 'INTEGER');
  add('messages', 'sender', 'TEXT');
  add('messages', 'kind', 'TEXT');
  add('messages', 'reply_to', 'INTEGER');
  add('messages', 'hops', 'INTEGER NOT NULL DEFAULT 0');
  add('messages', 'quiet', 'INTEGER NOT NULL DEFAULT 0');
  return db;
}
