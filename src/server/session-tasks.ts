import { open } from 'node:fs/promises';
import type { PastAction } from '../shared/recovery.ts';
import type { SavedSession, SessionTask, Subagent } from '../shared/sessions.ts';
import { checklist, clean, moveSteps } from './recovery.ts';
import { claudeFiles, rolloutPath } from './session-watch.ts';

type Row = Record<string, any>;
type Listed = PastAction & { owner?: string };
type Launch = { title: string; type: string; /** What the session calls it, also when it gives it a task. */ alias?: string; agent?: string; done?: boolean };

/** What the saved lines of one session say about its tasks, taken in one line at a time. */
abstract class Log {
  /** Finds the few lines worth reading. The group is the call that a result belongs to. */
  abstract look: RegExp;
  /** How lines begin that are never worth it. */
  skip?: RegExp;
  abstract take(row: Row): void;
  calls = new Map<string, Row>();
  list: Listed[] = [];
  finished: Listed[] = [];
  /** A new list takes the place of the old one. What was done on the old one stays done, what was not is dropped as the agent dropped it. */
  replace(next: Listed[]) {
    this.finished.push(...this.list.filter((t) => t.state === 'completed' && !next.some((n) => n.text === t.text)));
    this.list = next;
  }
}

class ClaudeLog extends Log {
  look = /"(?:name":"(?:TodoWrite|TaskCreate|TaskUpdate|Agent|Task|mcp__[\w-]+__update_plan)"|tool_use_id":"([^"]+)"|stop_reason":"end_turn")/g;
  // The app keeps copies of what it sent in the same file.
  skip = /^\{"type":"(?!user"|assistant")/;
  numbered = new Map<string, Listed>();
  launches = new Map<string, Launch>();
  stepped = false;
  /** Its last turn ended normally, as far as these lines say. */
  rested = false;
  take({ type, message, isSidechain, toolUseResult }: Row) {
    if (isSidechain || !['user', 'assistant'].includes(type)) return;
    for (const b of Array.isArray(message?.content) ? message.content : []) {
      if (type === 'assistant' && b?.type === 'tool_use' && b.id) {
        const input = b.input ?? {};
        this.calls.set(b.id, { name: b.name, input });
        if (['Agent', 'Task'].includes(b.name))
          this.launches.set(b.id, { title: clean(input.description), type: clean(input.subagent_type), ...(input.name && { alias: clean(input.name) }) });
      }
      if (type === 'user' && b?.type === 'tool_result') this.returned(b, toolUseResult);
    }
    // The desktop app checks off the step it was on when a turn ends normally.
    this.rested = message?.stop_reason === 'end_turn';
    if (this.rested && this.stepped) for (const s of this.list) if (s.state === 'in_progress') s.state = 'completed';
  }
  returned(b: Row, result?: Row) {
    const call = this.calls.get(b.tool_use_id);
    if (!call) return;
    this.calls.delete(b.tool_use_id);
    const { name, input } = call;
    const launch = this.launches.get(b.tool_use_id);
    if (launch) Object.assign(launch, { agent: result?.agentId, done: result?.status === 'completed' });
    if (b.is_error) return void this.launches.delete(b.tool_use_id);
    if (name === 'TodoWrite') this.replace(checklist(input.todos));
    if (name.endsWith('__update_plan')) {
      const next = moveSteps(this.list, input);
      if (Array.isArray(input.items)) this.replace(next);
      else this.list = next;
      this.stepped = true;
    }
    if (name === 'TaskCreate') {
      const said = Array.isArray(b.content) ? b.content.map((c: Row) => c.text ?? '').join(' ') : String(b.content);
      const number = /Task #(\d+) created/i.exec(said)?.[1];
      if (number) this.numbered.set(number, { kind: 'task', text: clean(input.subject), state: 'pending' });
    }
    const task = name === 'TaskUpdate' && this.numbered.get(String(input.taskId));
    if (!task) return;
    if (input.status === 'deleted') this.numbered.delete(String(input.taskId));
    else if (input.status) task.state = input.status;
    if (clean(input.subject)) task.text = clean(input.subject);
    if (clean(input.owner)) task.owner = clean(input.owner);
  }
}

/** Codex names a thread after the work it was started for, as in /root/check_links. */
export const threadTask = (path: unknown) => clean(path).split('/').at(-1)!.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());

class CodexLog extends Log {
  look = /"(?:name":"update_plan"|call_id":"([^"]+)"|type":"SubAgentActivity")/g;
  started = new Map<string, { title: string; kind: string; updated: number }>();
  take({ type, payload: p, timestamp }: Row) {
    if (type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'SubAgentActivity') {
      const { agent_thread_id: id, kind, agent_path } = p.item;
      // A thread also notes its talks with the one that started it.
      if (kind === 'started' || this.started.has(id)) this.started.set(id, { title: threadTask(agent_path) || 'Subagent', kind, updated: Date.parse(timestamp) || 0 });
    }
    if (type !== 'response_item') return;
    if (p.type === 'function_call' && p.name === 'update_plan') this.calls.set(p.call_id, checklist(JSON.parse(p.arguments).plan));
    if (p.type !== 'function_call_output' || !this.calls.has(p.call_id)) return;
    if (/^plan updated[.!]?$/i.test(String(p.output).trim())) this.replace(this.calls.get(p.call_id) as Listed[]);
    this.calls.delete(p.call_id);
  }
}

const STEP = 4 * 1024 * 1024;
const logs = new Map<string, { at: number; log: Log; reading: Promise<void> }>();

/** What a transcript says by now. It is only ever added to, so each time only what is new is read. */
async function follow<T extends Log>(path: string, make: new () => T): Promise<T> {
  let known = logs.get(path);
  if (!known) logs.set(path, (known = { at: 0, log: new make(), reading: Promise.resolve() }));
  const { reading } = known;
  // Two readers of the same file would count the same lines twice.
  known.reading = reading.then(() => readOn(path, known, make)).catch(() => {}); // It is gone, or cannot be read: what was read of it stands.
  await known.reading;
  return known.log as T;
}

async function readOn(path: string, known: { at: number; log: Log }, make: new () => Log) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (size < known.at) Object.assign(known, { at: 0, log: new make() });
    for (let length = STEP; known.at < size; ) {
      const buf = Buffer.allocUnsafe(Math.min(length, size - known.at));
      const { bytesRead } = await file.read(buf, 0, buf.length, known.at);
      const end = buf.subarray(0, bytesRead).lastIndexOf(10) + 1;
      // Only whole lines count. The last one may still be being written, and one with a picture in it can be very long.
      if (!end && known.at + bytesRead >= size) break;
      if (!end) length *= 2;
      else scan(buf.subarray(0, end), known.log);
      known.at += end;
    }
  } finally {
    await file.close();
  }
}

/** Parses only the lines that matter: most of a transcript is output and pictures. */
function scan(buf: Buffer, log: Log) {
  const text = buf.toString('latin1'); // one character per byte, so places in it are places in the file
  log.look.lastIndex = 0;
  for (let m; (m = log.look.exec(text)); ) {
    if (m[1] && !log.calls.has(m[1])) continue;
    const start = text.lastIndexOf('\n', m.index) + 1, end = text.indexOf('\n', m.index);
    log.look.lastIndex = end;
    if (log.skip?.test(text.slice(start, start + 20))) continue;
    try {
      log.take(JSON.parse(buf.toString('utf8', start, end)));
    } catch {
      /* a broken line */
    }
  }
}

const stateOf = (state = ''): SessionTask['state'] => (state === 'completed' ? 'done' : state === 'in_progress' ? 'working' : 'waiting');
/** Its own steps. Nobody is on one any more when the session is at rest. */
const own = (t: Listed, live: boolean): SessionTask => ({ title: t.text, state: !live && t.state === 'in_progress' ? 'stopped' : stateOf(t.state) });
// shortcut: a session with more shows only its latest 200, raise it if someone keeps such lists
const latest = (tasks: SessionTask[]) => tasks.slice(-200);

/** The subagents and the tasks of these conversations, given which of them Claude says are at work now. */
export async function claudeWork(sessions: Map<string, boolean>, root?: string) {
  const work = new Map<string, { subagents: Subagent[]; tasks: SessionTask[] }>();
  for (const [session, files] of await claudeFiles(new Set(sessions.keys()), root)) {
    // shortcut: messages that were rewound still count, follow parentUuid when that misleads someone
    const log = files.log ? await follow(files.log, ClaudeLog) : new ClaudeLog();
    // Claude does not always say that a chat is live. A turn that is still open and was written to minutes ago is.
    const live = sessions.get(session) || (!log.rested && Date.now() - files.at < 5 * 60_000);
    const launches = [...log.launches];
    const agents = files.agents.map((a) => {
      const [call, launch] = launches.find(([id, l]) => id === a.call || l.agent === a.id) ?? [];
      return { ...a, call, title: launch?.title || a.title, type: launch?.type || a.type, alias: launch?.alias };
    });
    const by = (a: { id?: string; type: string }) => ({ ...(a.id && { id: a.id }), name: a.type || 'Subagent' });
    const given = new Set<string>();
    const listed = [...log.finished, ...log.list, ...log.numbered.values()].map((t): SessionTask => {
      const agent = t.owner && agents.find((a) => a.alias === t.owner || a.id === t.owner);
      if (!agent) return own(t, live);
      given.add(agent.id);
      return { ...own(t, live || agent.active), by: by(agent) };
    });
    // One without files of its own was started where its files are not, or a moment ago. Without a word on how it went, it is left out.
    const elsewhere = launches.filter(([id, l]) => l.title && (l.done || log.calls.has(id)) && !agents.some((a) => a.call === id));
    work.set(session, {
      // Copies in a forked conversation did nothing here, so they are no agents of it. What they did is still among its tasks.
      subagents: agents.filter((a) => !a.copy).map(({ id, title, updated, active }) => ({ id, title, updated, active })),
      tasks: latest([
        ...listed,
        ...elsewhere.map(([, l]): SessionTask => ({ title: l.title, state: l.done ? 'done' : live ? 'working' : 'stopped', by: by(l) })),
        ...agents.filter((a) => a.title && !given.has(a.id)).map((a): SessionTask => ({ title: a.title, state: a.active ? 'working' : a.done ? 'done' : 'stopped', by: by(a) })),
      ]),
    });
  }
  return work;
}

/** The threads that a Codex thread started, oldest first, and its tasks. `listed` are those of them that Codex lists too. */
export async function codexWork(session: SavedSession, listed: SavedSession[], path?: string, root?: string) {
  const file = await rolloutPath(session.id, path, root);
  const log = file ? await follow(file, CodexLog) : new CodexLog();
  const agents = [
    ...[...log.started].map(([id, { title, kind, updated }]) => {
      const active = session.active && ['started', 'interacted'].includes(kind);
      return { id, title, updated, active, name: listed.find((s) => s.id === id)?.nickname, state: active ? 'working' : kind === 'completed' ? 'done' : 'stopped' } as const;
    }),
    ...listed.filter((s) => !log.started.has(s.id)).map(({ id, title, updated, active, nickname }) => ({ id, title, updated, active, name: nickname, state: active ? 'working' : 'done' }) as const),
  ].sort((a, b) => a.updated - b.updated);
  return {
    subagents: agents.map(({ id, title, updated, active }): Subagent => ({ id, title, updated, active })),
    tasks: latest([
      ...[...log.finished, ...log.list].map((t) => own(t, session.active)),
      ...agents.map(({ id, title, state, name }): SessionTask => ({ title, state, by: { id, name: name ?? 'Subagent' } })),
    ]),
  };
}
