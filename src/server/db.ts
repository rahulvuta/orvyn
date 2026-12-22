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
      path TEXT PRIMARY KEY, setup_command TEXT NOT NULL, opened_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(path),
      name TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, task TEXT NOT NULL,
      status TEXT NOT NULL, activity TEXT NOT NULL, session TEXT,
      branch TEXT NOT NULL, base TEXT NOT NULL, worktree TEXT,
      input INTEGER, cached INTEGER, output INTEGER,
      x REAL NOT NULL, y REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL REFERENCES agents(id),
      body TEXT NOT NULL, delivered_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES agents(id),
      kind TEXT NOT NULL, action TEXT NOT NULL, cwd TEXT NOT NULL, reason TEXT NOT NULL,
      state TEXT NOT NULL, decided_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL REFERENCES agents(id),
      summary TEXT NOT NULL, base TEXT NOT NULL, head TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'submitted', review TEXT NOT NULL DEFAULT 'none'
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL REFERENCES agents(id),
      type TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_by_agent ON events(agent, id);
  `);
  return db;
}
