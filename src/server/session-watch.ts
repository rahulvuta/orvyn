import { watch, type FSWatcher } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { homedir } from 'node:os';
import type { Provider } from '../shared/types.ts';
import type { SavedSession } from '../shared/sessions.ts';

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
