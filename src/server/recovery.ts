import { homedir } from 'node:os';
import { join, sep, basename, isAbsolute, relative } from 'node:path';
import { open, realpath } from 'node:fs/promises';
import { redact, UserError } from './engine.ts';
import { git } from './worktrees.ts';
import { asked } from '../shared/title.ts';
import type { Usage } from '../shared/types.ts';
import type { PastAction, Summary, Commit } from '../shared/recovery.ts';

type Row = Record<string, any>;
export const clean = (v: unknown) => (typeof v === 'string' ? redact(v.trim()).slice(0, 350) : '');
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
function tokens(raw: Row | undefined, claude: boolean): Usage | undefined {
  if (!raw) return;
  const { input_tokens: input, output_tokens: output } = raw;
  const cached = claude ? (raw.cache_read_input_tokens ?? 0) : (raw.cached_input_tokens ?? 0);
  const created = claude ? (raw.cache_creation_input_tokens ?? 0) : 0;
  if (![input, output, cached, created].every(count)) return;
  const total = claude ? input + cached + created : input;
  if (cached > total) return;
  return { input: total, cached, output };
}
// Do not surface command arguments or tool outputs in automatic history.
function command(value: unknown) {
  const name = typeof value === 'string' ? basename(value.trim().split(/\s+/)[0]) : '';
  return [
    'git',
    'npm',
    'npx',
    'node',
    'pnpm',
    'yarn',
    'bun',
    'python',
    'python3',
    'cargo',
    'go',
    'swift',
    'swiftc',
    'make',
    'rg',
    'ls',
    'cat',
    'sed',
    'grep',
    'pytest',
    'tsc',
    'docker',
    'bash',
    'zsh',
  ].includes(name)
    ? name
    : 'Command';
}
export function checklist(steps: unknown) {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) => {
    const text = clean(step?.step ?? step?.content);
    return text
      ? [
          {
            kind: 'task' as const,
            text,
            state: ['completed', 'in_progress', 'pending'].includes(step.status) ? String(step.status) : 'unknown',
          },
        ]
      : [];
  });
}
const EDITS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
/** The line `git commit` prints: `[main 1a2b3c4] What changed`. */
const made = (output: string) => [...output.matchAll(/^\[[^\]\n]*\b([0-9a-f]{7,40})\] /gm)].map((m) => m[1]);
const inside = (paths: string[], cwd: string) => {
  const own = paths.map((p) => (isAbsolute(p) ? relative(cwd, p) : p)).filter((p) => p && !p.startsWith('..') && !isAbsolute(p));
  return [...new Set(own)].slice(-60);
};
/** The checklist tool of the Claude desktop app: a whole list, or steps moved on by number. */
export function moveSteps(steps: PastAction[], input: Row): PastAction[] {
  if (Array.isArray(input.items)) return checklist(input.items);
  const next = steps.map((s) => ({ ...s }));
  const now = next.findIndex((s) => s.state === 'in_progress');
  if (input.advance) {
    if (next[now]) next[now].state = 'completed';
    const following = next.find((s) => s.state === 'pending');
    if (following) following.state = 'in_progress';
  }
  for (const n of Array.isArray(input.done) ? input.done : []) if (next[n - 1]) next[n - 1].state = 'completed';
  if (next[input.start - 1]) next[input.start - 1].state = 'in_progress';
  return next;
}
function finish(id: string, actions: PastAction[], tasks: PastAction[], partial: boolean, usage?: Usage): Summary {
  const selected = [
    ...actions.filter((x) => x.kind === 'request').slice(-20),
    ...actions.filter((x) => x.kind !== 'request').slice(-100),
    ...tasks.slice(-80),
  ];
  return { id, actions: selected, partial: partial || selected.length < actions.length + tasks.length, usage };
}
export function claudeSummary(id: string, messages: Row[], cwd = ''): Summary {
  const actions: PastAction[] = [];
  const calls = new Map<string, PastAction>();
  const usages = new Map<string, Usage>();
  const tasks = new Map<string, PastAction>();
  const creates = new Map<string, string>();
  const updates = new Map<string, Row>();
  const commands = new Map<string, unknown>();
  let todos: PastAction[] = [];
  let partial = false;
  let steps: PastAction[] = [];
  let last: Summary['last'] = 'open';
  let recap = '';
  const files: string[] = [], hashes: string[] = [];
  for (const { type, message } of messages) {
    if (!message) continue;
    if (type === 'assistant') {
      const u = tokens(message.usage, true);
      if (u && message.id) usages.set(message.id, u);
      else partial = true;
    }
    const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
    if (!Array.isArray(blocks)) continue;
    for (const b of blocks) if (type === 'user' && b?.type === 'text' && /^This session is being continued/.test(b.text ?? '')) recap = redact(b.text.replace(/^[\s\S]*?Primary Request and Intent:?/, '').trim()).slice(0, 1400);
    last = type === 'assistant' && !blocks.some((b) => b?.type === 'tool_use') ? 'done' : 'open';
    for (const b of blocks) {
      if (b?.type === 'text' && type === 'user' && asked(b.text ?? '')) actions.push({ kind: 'request', text: clean(asked(b.text)) });
      if (b?.type === 'tool_use' && type === 'assistant' && b.id) {
        const name = clean(b.name);
        const input = b.input ?? {};
        const file = ['Read', 'Write', 'Edit', 'MultiEdit'].includes(name) ? clean(input.file_path) : '';
        const action: PastAction = {
          kind: name.startsWith('mcp__') ? 'mcp' : name === 'ExitPlanMode' ? 'plan' : 'tool',
          text: file ? name + ' · ' + file : name === 'Bash' ? command(input.command) : name,
        };
        actions.push(action);
        calls.set(b.id, action);
        if (name === 'Bash') commands.set(b.id, input.command);
        if (name === 'TaskCreate') creates.set(b.id, clean(input.subject));
        if (name === 'TaskUpdate' || name === 'TodoWrite') updates.set(b.id, input);
        if (EDITS.includes(name)) files.push(clean(input.file_path ?? input.notebook_path));
        if (name.endsWith('__update_plan')) {
          steps = moveSteps(steps, input);
          if (clean(input.intro)) actions.push({ kind: 'plan', text: clean(input.intro) });
        }
      }
      if (b?.type === 'tool_result' && type === 'user') {
        const call = calls.get(b.tool_use_id);
        if (!call) continue;
        call.state = b.is_error ? 'failed' : 'returned';
        if (b.is_error) continue;
        const name = creates.get(b.tool_use_id);
        if (/\bgit\b[\s\S]*\bcommit\b/.test(String(commands.get(b.tool_use_id) ?? ''))) hashes.push(...made(typeof b.content === 'string' ? b.content : (b.content ?? []).map((c: Row) => c.text ?? '').join('\n')));
        const result = Array.isArray(b.content) ? b.content.map((c: Row) => clean(c.text)).join(' ') : clean(b.content);
        const number = /Task #(\d+) created/i.exec(result)?.[1];
        if (name && number) tasks.set(number, { kind: 'task', text: name, state: 'pending' });
        const update = updates.get(b.tool_use_id);
        if (!update) continue;
        if (call.text === 'TodoWrite') todos = checklist(update.todos);
        const task = tasks.get(String(update.taskId));
        if (!task) continue;
        if (update.status === 'deleted') tasks.delete(String(update.taskId));
        if (clean(update.subject)) task.text = clean(update.subject);
        if (['pending', 'in_progress', 'completed'].includes(update.status)) task.state = update.status;
      }
    }
  }
  const usage = usages.size
    ? Array.from(usages.values()).reduce((a, b) => ({
        input: a.input + b.input,
        output: a.output + b.output,
        cached: a.cached + b.cached,
      }))
    : undefined;
  // The desktop app checks off the step it was on when a turn ends normally.
  if (last === 'done') for (const s of steps) if (s.state === 'in_progress') s.state = 'completed';
  return { ...finish(id, actions, [...todos, ...tasks.values(), ...steps], partial, usage), last, files: inside(files, cwd), commits: hashes, ...(recap && { recap }) };
}

// The app server supplies the rollout path. Only accept matching local session logs.
// Read a bounded tail for cumulative usage, never add successive snapshots together.
export async function rollout(
  id: string,
  path: string | undefined,
  root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'),
) {
  if (!path) return {};
  try {
    const file = await realpath(path);
    if (!file.startsWith((await realpath(root)) + sep) || !basename(file).endsWith('-' + id + '.jsonl')) return {};
    const handle = await open(file, 'r');
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) return {};
      const { size } = stats;
      const read = async (offset: number, length: number) => {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buf, 0, length, offset);
        return buf.toString('utf8', 0, bytesRead);
      };
      const meta = JSON.parse((await read(0, 65536)).split('\n')[0]);
      if (meta.type !== 'session_meta' || meta.payload?.id !== id) return {};
      const start = Math.max(0, size - 4 * 1024 * 1024);
      const lines = (await read(start, size - start)).split('\n');
      let usage: Usage | undefined;
      let tasks: PastAction[] = [];
      const plans = new Map<string, PastAction[]>();
      for (const line of lines) {
        if (!line.includes('token_count') && !line.includes('update_plan') && !line.includes('function_call_output')) continue;
        try {
          const { type, payload: p } = JSON.parse(line);
          if (type === 'event_msg' && p.type === 'token_count') usage = tokens(p.info?.total_token_usage, false) ?? usage;
          if (type === 'response_item' && p.type === 'function_call' && p.name === 'update_plan' && p.call_id)
            plans.set(p.call_id, checklist(JSON.parse(p.arguments).plan));
          if (
            type === 'response_item' &&
            p.type === 'function_call_output' &&
            plans.has(p.call_id) &&
            typeof p.output === 'string' &&
            /^plan updated[.!]?$/i.test(p.output.trim())
          )
            tasks = plans.get(p.call_id)!;
        } catch {
          /* Partial lines at the read boundary. */
        }
      }
      return { usage, tasks };
    } finally {
      await handle.close();
    }
  } catch {
    return {};
  }
}

export function codexSummary(id: string, turns: Row[], more: boolean, log: { usage?: Usage; tasks?: PastAction[] } = {}, cwd = '') {
  const actions: PastAction[] = [];
  const files: string[] = [], hashes: string[] = [];
  for (const t of turns) {
    const at = t.startedAt ? t.startedAt * 1000 : undefined;
    for (const item of t.items ?? []) {
      const state = clean(item.status);
      switch (item.type) {
        case 'userMessage': {
          const text = clean(
            item.content
              ?.filter((b: Row) => b.type === 'text')
              .map((b: Row) => asked(b.text ?? ''))
              .join(' '),
          );
          if (text) actions.push({ kind: 'request', text, at });
          break;
        }
        case 'plan':
          actions.push({ kind: 'plan', text: clean(item.text), at });
          break;
        case 'commandExecution':
          if (/\bgit\b/.test(item.command ?? '')) hashes.push(...made(String(item.aggregatedOutput ?? '')));
          actions.push({
            kind: 'tool',
            text: command(item.command) + (Number.isInteger(item.exitCode) ? ' · exit ' + item.exitCode : ''),
            state,
            at,
          });
          break;
        case 'fileChange':
          files.push(...(item.changes ?? []).map((c: Row) => clean(c.path)));
          actions.push({
            kind: 'tool',
            text: 'File change · ' + clean(item.changes?.map((c: Row) => clean(c.path)).join(', ')),
            state,
            at,
          });
          break;
        case 'mcpToolCall':
          actions.push({ kind: 'mcp', text: clean(item.server) + ' / ' + clean(item.tool), state, at });
          break;
        case 'exitedReviewMode':
          actions.push({ kind: 'review', text: clean(item.review) || 'Review ended', at });
          break;
      }
    }
    if (t.status)
      actions.push({ kind: 'turn', text: 'Codex turn', state: clean(t.status), at: t.completedAt ? t.completedAt * 1000 : at });
  }
  const state = turns.at(-1)?.status;
  return { ...finish(id, actions, log.tasks ?? [], more, log.usage), last: state === 'completed' ? 'done' as const : state === 'failed' ? 'failed' as const : 'open' as const, files: inside(files, cwd), commits: hashes };
}

export async function commits(project: string): Promise<Commit[]> {
  const log = await git(project, ['-c', 'core.quotePath=false', 'log', 'HEAD', '-100', '--no-show-signature', '--no-color', '--shortstat', '--format=%x01%H%x00%ct%x00%an%x00%s%x00']);
  return log.split('\x01').slice(1).map((row) => {
    const [hash, at, author, subject, stat] = row.split('\0');
    const n = (what: RegExp) => Number(what.exec(stat)?.[1] ?? 0);
    return { hash, at: Number(at) * 1000, author: clean(author), subject: clean(subject), files: n(/(\d+) files? changed/), added: n(/(\d+) insertion/), removed: n(/(\d+) deletion/) };
  });
}

/** What one recent commit changed, against its first parent. */
export async function commitDiff(project: string, hash: string) {
  if (!(await commits(project)).some((c) => c.hash === hash)) throw new UserError('This commit is outside recent repository history.');
  const diff = await git(project, ['-c', 'core.quotePath=false', 'show', '--no-ext-diff', '--no-textconv', '--no-color', '--no-show-signature', '--src-prefix=a/', '--dst-prefix=b/', '--format=', '--diff-merges=first-parent', hash, '--']);
  return redact(diff.trimStart()).slice(0, 2_000_000);
}
