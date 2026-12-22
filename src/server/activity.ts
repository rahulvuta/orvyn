import type { DatabaseSync } from 'node:sqlite';
import { ACTIVITY_TYPES, type ActivityPage, type LogEvent } from '../shared/types.ts';
import { UserError, type Engine } from './engine.ts';
import type { Route } from './http.ts';

const PAGE = 50;

/** Leaves out the first half of what is shown once: an answered approval and a finished tool. Also token counts and steps that only lead to the next event. */
const SHOWN = `e.type <> 'usage'
  AND NOT (e.type = 'approval' AND e.data ->> 'state' = 'pending' AND EXISTS (SELECT 1 FROM approvals p WHERE p.id = e.data ->> 'id' AND p.state <> 'pending'))
  AND NOT (e.type = 'tool' AND e.data ->> 'state' = 'started' AND EXISTS (SELECT 1 FROM events d WHERE d.agent = e.agent AND d.id > e.id AND d.type = 'tool' AND d.data ->> 'id' = e.data ->> 'id' AND d.data ->> 'state' <> 'started'))
  AND NOT (e.type = 'status' AND (coalesce(e.data ->> 'detail', '') = 'Needs your approval' OR (e.data ->> 'from' IS NOT NULL AND e.data ->> 'to' IN ('queued', 'running'))))
  AND NOT (e.type = 'change' AND coalesce(e.data ->> 'state', '') = 'validating')`;

/** What a row shows. A command's output is not searched, because the row could not show why it matched. */
const WORDS = `concat_ws(' ', a.name, ${['text', 'detail', 'action', 'summary', 'note', 'state', 'to', 'verdict'].map((k) => `e.data ->> '${k}'`).join(', ')})`;

const whole = (v: unknown) => { if (!Number.isSafeInteger(v)) throw new UserError('Expected a whole number.'); return v as number; };
const words = (v: unknown) => { if (typeof v !== 'string') throw new UserError('Expected text.'); return v; };

/** What happened in the open project, newest first, one page at a time. */
export const activityRoutes = ({ engine, db }: { engine: Engine; db: DatabaseSync }): Route => async (method, [area], b): Promise<ActivityPage | undefined> => {
  if (method !== 'POST' || area !== 'activity') return;
  const project = engine.project()?.path ?? '';
  const where = ['a.project = ?', SHOWN], values: (string | number)[] = [project];
  const add = (sql: string, ...v: (string | number)[]) => { where.push(sql); values.push(...v); };
  if (b.before) add('e.id < ?', whole(b.before));
  if (b.agent) add('e.agent = ?', words(b.agent));
  if (b.type) {
    const types = Object.hasOwn(ACTIVITY_TYPES, words(b.type)) && ACTIVITY_TYPES[b.type as keyof typeof ACTIVITY_TYPES].types;
    if (!types) throw new UserError('Choose a type from the list.');
    add(`e.type IN (${types.map(() => '?').join(', ')})`, ...types);
  }
  // A task is known by the event that started it, and lasts until its agent is given the next one.
  if (b.task) {
    const start = whole(b.task);
    add(`e.agent = (SELECT agent FROM events WHERE id = ?) AND e.id >= ?
      AND NOT EXISTS (SELECT 1 FROM events n WHERE n.agent = e.agent AND n.type = 'task' AND n.id > ? AND n.id <= e.id)`, start, start, start);
  }
  if (b.search) add(`instr(lower(${WORDS}), lower(?)) > 0`, words(b.search).trim());
  // CROSS JOIN keeps SQLite reading events from the newest, so it can stop after one page.
  const rows = db.prepare(`SELECT e.id, e.agent, e.type, e.at, json_remove(e.data, '$.output') AS data FROM events e CROSS JOIN agents a ON a.id = e.agent
    WHERE ${where.join(' AND ')} ORDER BY e.id DESC LIMIT ${PAGE + 1}`).all(...values) as { id: number; agent: string; type: LogEvent['type']; at: number; data: string }[];
  return { events: rows.slice(0, PAGE).map((r) => ({ id: r.id, agentId: r.agent, type: r.type, at: r.at, data: JSON.parse(r.data) })), more: rows.length > PAGE, tasks: b.before ? [] : tasks(db, project) };
};

/** Every task an agent was given, newest first. */
// shortcut: agents made before tasks were logged have one entry under their latest task, which only matters for old data.
const tasks = (db: DatabaseSync, project: string) => db.prepare(`SELECT e.id, e.agent AS agentId, substr(CASE e.type WHEN 'task' THEN e.data ->> 'text' ELSE a.task END, 1, 200) AS title
  FROM events e JOIN agents a ON a.id = e.agent
  WHERE e.id IN (SELECT id FROM events WHERE type = 'task' UNION SELECT (SELECT min(id) FROM events WHERE agent = agents.id) FROM agents) AND a.project = ? ORDER BY e.id DESC`).all(project).map((r) => ({ ...r })) as ActivityPage['tasks'];
