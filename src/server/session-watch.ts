import { watch, type FSWatcher } from 'node:fs';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { homedir } from 'node:os';
import type { Provider } from '../shared/types.ts';
import type { SavedSession, Subagent } from '../shared/sessions.ts';

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const codexLogs = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

// Filesystem events are hints only. The normal provider listing enforces project membership.
export function watchSessions(signal: (provider: Provider) => void) {
  const watchers = new Map<string, FSWatcher>();
  const pending = new Map<Provider, NodeJS.Timeout>();
  function attach(provider: Provider, dir: string, registry = false) {
    const key = provider + ':' + dir;
    if (watchers.has(key)) return;
    try {
      const watcher = watch(dir, { recursive: !registry, persistent: false }, (_, name) => {
        if (name && !(registry ? /^\d+\.json$/.test(name) : name.endsWith('.jsonl'))) return;
        if (pending.has(provider)) return;
        pending.set(
          provider,
          setTimeout(() => {
            pending.delete(provider);
            signal(provider);
          }, 650),
        );
      });
      watchers.set(key, watcher);
      watcher.on('error', () => watcher.close());
      watcher.on('close', () => watchers.delete(key));
    } catch {
      // The provider may be missing or the volume may not support watches.
    }
  }
  function start() {
    attach('claude', join(claudeHome(), 'projects'));
    attach('claude', join(claudeHome(), 'sessions'), true);
    attach('codex', codexLogs());
  }
  start();
  const retry = setInterval(start, 20000);
  return () => {
    clearInterval(retry);
    for (const watcher of watchers.values()) watcher.close();
    for (const timer of pending.values()) clearTimeout(timer);
  };
}

async function readChunk(path: string, tail: boolean) {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return;
    const length = Math.min(stat.size, 65536);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await file.read(buf, 0, length, tail ? stat.size - length : 0);
    return { text: buf.toString('utf8', 0, bytesRead), updated: stat.mtimeMs };
  } finally {
    await file.close();
  }
}

// Claude Code publishes per-process status separately from the SDK's saved sessions.
export async function busyClaude(dir = join(claudeHome(), 'sessions')) {
  const busy = new Set<string>();
  const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const file of files) {
    if (!file.isFile() || !/^\d+\.json$/.test(file.name)) continue;
    try {
      const data = await readChunk(join(dir, file.name), false);
      if (!data) continue;
      const row = JSON.parse(data.text);
      if (!Number.isSafeInteger(row.pid) || row.pid <= 0 || file.name !== row.pid + '.json') continue;
      if (!['busy', 'running', 'waiting', 'waiting_for_permission'].includes(row.status)) continue;
      process.kill(row.pid, 0); // Existence check only. Ignore records left by exited processes.
      busy.add(row.sessionId);
    } catch {
      // The registry is optional and can change while being read.
    }
  }
  return busy;
}

type Block = { type?: string; id?: string; name?: string; tool_use_id?: string; text?: string };

/** Whether the end of a subagent's transcript says that it is done. Undefined if it does not say. */
function ended(text: string): boolean | undefined {
  const handed = new Set<string>();
  let last: { type: string; stop?: string; blocks: Block[] } | undefined;
  for (const line of text.split('\n')) {
    try {
      const { type, message } = JSON.parse(line);
      if (type !== 'user' && type !== 'assistant') continue;
      const blocks: Block[] = Array.isArray(message?.content) ? message.content : [{ type: 'text', text: String(message?.content) }];
      for (const b of blocks) if (b.type === 'tool_use' && b.name === 'SubagentHandback') handed.add(b.id!);
      last = { type, stop: message?.stop_reason, blocks };
    } catch {
      /* cut off, or still being written */
    }
  }
  if (!last) return;
  if (last.type === 'assistant') return last.stop === 'end_turn';
  return last.blocks.some((b) => handed.has(b.tool_use_id!) || b.text?.startsWith('[Request interrupted'));
}

/** The subagents of these conversations that wrote something after `since`, oldest first. Copies in a forked conversation have no name of their own and are left out. */
export async function claudeSubagents(sessions: Set<string>, since: number, root = join(claudeHome(), 'projects')) {
  const found = new Map<string, Subagent[]>();
  // A conversation can move to another folder while its files stay, so every project is looked through.
  await Promise.all((await readdir(root).catch(() => [])).map(async (project) => {
    for (const session of (await readdir(join(root, project)).catch(() => [])).filter((name) => sessions.has(name))) {
      const dir = join(root, project, session, 'subagents');
      const agents = await Promise.all((await readdir(dir).catch(() => [])).map(async (name): Promise<Subagent | undefined> => {
        const id = /^agent-([a-zA-Z0-9_-]+)\.meta\.json$/.exec(name)?.[1];
        if (!id) return;
        try {
          const path = join(dir, `agent-${id}.jsonl`), updated = Math.floor((await stat(path)).mtimeMs);
          if (updated < since) return;
          const meta = JSON.parse(await readFile(join(dir, name), 'utf8'));
          const quiet = Date.now() - updated;
          // It is marked finished once, also if it is given more to do later. One that was killed never says it is done.
          const active = quiet < (meta.finished ? 2 : 30) * 60_000 && !(ended((await readChunk(path, true))?.text ?? '') ?? !!meta.finished);
          return { id, title: String(meta.description || meta.agentType || 'Subagent'), updated, active };
        } catch {
          return; // it was only just started, or removed meanwhile
        }
      }));
      const known = agents.filter((a) => a !== undefined).sort((a, b) => a.updated - b.updated);
      if (known.length) found.set(session, known);
    }
  }));
  return found;
}

// A second app-server can report an externally running thread as unloaded.
// Track recent persisted turn markers without passing log paths or contents to the UI.
export async function codexActivity(session: SavedSession, path?: string, root = codexLogs()) {
  if (!path) return;
  try {
    const file = await realpath(path);
    if (!file.startsWith((await realpath(root)) + sep) || !basename(file).endsWith('-' + session.id + '.jsonl')) return;
    const data = await readChunk(file, true);
    if (!data) return;
    session.updated = Math.max(session.updated, Math.floor(data.updated));
    if (Date.now() - data.updated > 30 * 60_000) return;
    for (const line of data.text.split('\n').reverse()) {
      if (!line.includes('event_msg')) continue;
      try {
        const { type, payload } = JSON.parse(line);
        if (type !== 'event_msg') continue;
        if (['task_complete', 'turn_aborted', 'turn_complete'].includes(payload?.type)) return;
        if (['task_started', 'turn_started', 'agent_message', 'exec_command_begin', 'exec_command_end'].includes(payload?.type)) {
          session.active = true;
          return;
        }
      } catch {
        /* incomplete line */
      }
    }
  } catch {
    /* The provider listing still works without a local rollout. */
  }
}
