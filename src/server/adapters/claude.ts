import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { query, type Options, type Query, type SDKControlGetUsageResponse, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Limit, Limits, ProviderInfo, Usage } from '../../shared/types.ts';
import { launch, usable } from '../outside.ts';
import { git, writesInside } from '../worktrees.ts';
import { cheap, INSTRUCTIONS, offered, SMALL, type Adapter, type OpenOptions, type Session } from './adapter.ts';

const run = promisify(execFile);

/** The user's own installed Claude Code, signed in by them. Orvyn never handles the login. */
const findClaude = async () => {
  try { return (await run('/usr/bin/which', ['claude'])).stdout.trim(); } catch { throw new Error('Claude Code is not installed. Run `npm install -g @anthropic-ai/claude-code`.'); }
};

const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// Native subagents would work out of sight, and questions belong in the agent's reply.
/** Read from the environment by Claude Code, so the token is not on a command line that `ps` shows. */
const TOKEN = 'ORVYN_AGENT_TOKEN';
const HIDDEN = ['Agent', 'Task', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
  // Reading a server's resources would reach it without asking the user.
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool'];

const isolated: Options = {
  settingSources: [], strictMcpConfig: true, permissionMode: 'default', disallowedTools: HIDDEN,
  // Background tasks and timers would start work outside a turn you asked for.
  // npm's look for its own updates would ask you for the network after every `npm test` in the sandbox.
  // The last one makes it say why it did not start, such as a sandbox it cannot set up.
  env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_DISABLE_CRON: '1', npm_config_update_notifier: 'false', CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1' },
};

/** Sign-in files no agent needs. Claude Code hides some of these by itself; naming them keeps them hidden. */
const SECRETS = ['.ssh', '.aws', '.config/gh', '.config/gcloud', '.config/git/credentials', '.git-credentials', '.netrc', '.npmrc', '.pypirc',
  '.kube', '.docker/config.json', '.claude.json', '.claude/.credentials.json', '.codex/auth.json', 'Library/Keychains'].map((path) => `~/${path}`);
/** Variables that look like they hold a secret, by their name or as a password inside a URL. */
export const secretVars = () => Object.entries(process.env).filter(([name, value]) => /^[A-Za-z_]\w*$/.test(name)
  && (/TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|APIKEY|(^|_)(KEY|PAT|AUTH)($|_)/i.test(name) || /:\/\/[^/\s]*:[^/\s]*@/.test(value!))).map(([name]) => name);

/**
 * Commands run inside Claude Code's sandbox, and each one is still asked about. They write in the worktree and in temp
 * folders, never in Git's own files, which Orvyn later uses outside the sandbox. A read-only role cannot write in the
 * worktree either. If the sandbox cannot start, Claude Code stops with an error and no command runs.
 */
async function sandbox(o: OpenOptions, keys: string[]): Promise<NonNullable<Options['sandbox']>> {
  // A worktree's .git is a file that points into the main repository. Both can be read and not written.
  const shared = await git(o.cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then((s) => [s.trim()], () => []);
  return {
    enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false,
    filesystem: { denyWrite: [join(o.cwd, '.git'), ...shared, ...(o.access === 'read' ? [o.cwd] : [])], denyRead: o.hidden ?? [] },
    credentials: {
      preset: 'standard', files: SECRETS.map((path) => ({ path, mode: 'deny' as const })),
      envVars: [...new Set([TOKEN, ...keys.filter(Boolean), ...secretVars()])].map((name) => ({ name, mode: 'deny' as const })),
    },
    // Tests that start a server on localhost need this. Any other host is asked about.
    network: { allowLocalBinding: true },
  };
}

const describe = (name: string, input: Record<string, any>) =>
  name === 'Bash' ? `$ ${input.command}` : name.startsWith('mcp__') ? name.slice(5).replace('__', ': ') : `${name} ${input.file_path ?? input.notebook_path ?? input.pattern ?? input.path ?? input.url ?? input.query ?? ''}`.trim();

const resultText = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text ?? '').join('\n') : '';

/** Asks Claude Code something about itself. No message is sent, so no model runs. */
async function ask<T>(path: string, read: (q: Query) => Promise<T>): Promise<T> {
  let finish = () => {};
  const open = new Promise<void>((ok) => { finish = ok; });
  const q = query({ prompt: (async function* (): AsyncGenerator<SDKUserMessage> { await open; })(), options: { ...isolated, pathToClaudeCodeExecutable: path } });
  try { return await read(q); } finally { finish(); q.close(); }
}

export function claudeLimits(limits: SDKControlGetUsageResponse['rate_limits']): Limit[] {
  if (!limits) return [];
  const windows = [
    ['5 hours', limits.five_hour], ['7 days', limits.seven_day], ['7 days, Opus', limits.seven_day_opus], ['7 days, Sonnet', limits.seven_day_sonnet],
    ...(limits.model_scoped ?? []).map((w) => [`7 days, ${w.display_name}`, w] as const),
  ] as const;
  return windows.flatMap(([name, w]) => w ? [{ name, used: w.utilization ?? null, resetsAt: w.resets_at ? Date.parse(w.resets_at) : null }] : []);
}

export const claude: Adapter = {
  provider: 'claude',

  async check(): Promise<ProviderInfo> {
    const info: ProviderInfo = { provider: 'claude', version: '', models: [], problem: null };
    try {
      const path = await findClaude();
      info.version = (await run(path, ['--version'])).stdout.trim();
      const status = await run(path, ['auth', 'status']).then((r) => JSON.parse(r.stdout), () => ({ loggedIn: false })); // signed out exits non-zero
      if (!status.loggedIn && !process.env.ANTHROPIC_API_KEY) return { ...info, problem: 'Claude Code is signed out. Run `claude auth login`.' };
      info.models = offered('claude', (await ask(path, (q) => q.supportedModels())).map((m) => ({ id: m.value, label: m.displayName })));
    } catch (e) { info.problem = (e as Error).message; }
    return info;
  },

  async limits(): Promise<Limits> {
    let limits: Limit[] = [], problem: string | null = null;
    try {
      // shortcut: the SDK marks this call experimental and will rename it, switch when it is stable. If it is gone, the panel says so.
      const r = await ask(await findClaude(), (q) => q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }));
      limits = claudeLimits(r.rate_limits);
      if (!limits.length) problem = r.rate_limits_available ? 'Claude Code could not read its limits just now.' : 'Claude Code reports no plan limits for this sign-in.';
    } catch (e) { problem = `Claude Code gave no limits: ${(e as Error).message}`; }
    return { source: 'Claude Agent SDK, experimental', at: Date.now(), limits, problem };
  },

  async ask(instructions, text) {
    const q = query({ prompt: text, options: { ...isolated, pathToClaudeCodeExecutable: await findClaude(), model: SMALL.claude, effort: 'low', systemPrompt: instructions, tools: [], maxTurns: 1, persistSession: false } });
    const timer = setTimeout(() => q.close(), 60_000);
    try {
      for await (const m of q) if (m.type === 'result') { if (m.subtype === 'success' && !m.is_error) return m.result; break; }
      throw new Error('Claude Code gave no answer.');
    } finally { clearTimeout(timer); q.close(); }
  },

  async open(o: OpenOptions): Promise<Session> {
    const outbox: string[] = [];
    let wake = () => {};
    let closed = false;
    let interrupted = false;
    async function* input(): AsyncGenerator<SDKUserMessage> {
      while (!closed) {
        while (outbox.length) yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: outbox.shift()! } };
        await new Promise<void>((ok) => { wake = ok; });
      }
    }

    const outside = usable(o);
    const granted = Object.fromEntries(outside.map((s) => [s.name, {
      // Loaded before the first turn, so the agent has its tools from the start. The key's name is filled in by Claude Code.
      alwaysLoad: true,
      ...(s.url ? { type: 'http' as const, url: s.url, ...(s.key && { headers: { Authorization: `Bearer \${${s.key}}` } }) }
        : { ...launch(s), ...(s.key && { env: { [s.key]: `\${${s.key}}` } }) }),
    }]));

    const q = query({
      prompt: input(),
      options: {
        ...isolated,
        cwd: o.cwd, model: o.model, ...(cheap() && { effort: 'low' }), resume: o.forkId ?? o.resumeId, ...(o.forkId && { forkSession: true }), includePartialMessages: true,
        pathToClaudeCodeExecutable: await findClaude(),
        systemPrompt: { type: 'preset', preset: 'claude_code', append: `${INSTRUCTIONS}\n\n${o.instructions}` },
        sandbox: await sandbox(o, outside.map((s) => s.key)),
        settingsDelivery: 'argv', // it holds paths and variable names, no secrets
        // The sandbox holds commands only. These rules keep the file tools out of the same places.
        disallowedTools: [...HIDDEN, ...(o.access === 'read' ? EDITS : []), ...[...SECRETS, ...(o.hidden ?? []).map((path) => `/${path}`)].flatMap((path) => [`Read(${path})`, `Read(${path}/**)`])],
        ...(o.mcp && {
          // Without the allowlist setting, an outside command would get every variable you have set.
          env: { ...isolated.env, [TOKEN]: o.mcp.token, CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1' },
          mcpServers: { orvyn: { type: 'http', alwaysLoad: true, url: o.mcp.url, headers: { Authorization: `Bearer \${${TOKEN}}` } }, ...granted },
          allowedTools: o.mcp.tools.map((t) => `mcp__orvyn__${t}`), // these skip canUseTool; Orvyn's server checks them itself
        }),
        canUseTool: async (name, toolInput, { blockedPath, decisionReason }) => {
          if (EDITS.has(name)) {
            if (o.access === 'read') return { behavior: 'deny', message: 'Your role is read-only, so Orvyn refuses file edits.' };
            const path = String(toolInput.file_path ?? toolInput.notebook_path ?? '');
            // Edits inside the worktree are the job, edits outside never happen.
            return path && writesInside(o.cwd, path) ? { behavior: 'allow', updatedInput: toolInput } : { behavior: 'deny', message: 'Orvyn only allows edits inside your own worktree.' };
          }
          // The sandbox asks here before a command reaches a new host. A yes lasts as long as the session.
          const host = name === 'SandboxNetworkAccess' ? String(toolInput.host) : '';
          const from = outside.find((s) => name.startsWith(`mcp__${s.name}__`))?.name;
          const { allow, note } = await o.onApproval({
            kind: host ? 'network' : name === 'Bash' ? 'command' : from ? 'outside' : 'tool',
            action: host ? host : name === 'Bash' ? String(toolInput.command) : from ? `${from}: ${name.slice(from.length + 7)} ${JSON.stringify(toolInput, null, 2)}` : `${name} ${JSON.stringify(toolInput, null, 2)}`,
            cwd: o.cwd,
            reason: String(toolInput.description ?? decisionReason ?? '') + (blockedPath ? ` (path: ${blockedPath})` : ''),
          });
          return allow ? { behavior: 'allow', updatedInput: toolInput } : { behavior: 'deny', message: note ? `The user declined: ${note}` : 'The user declined this.' };
        },
      },
    });

    void (async () => {
      const names = new Map<string, string>();
      let waiting = new Set(outside.map((s) => s.name));
      /** Says once which outside servers did not start. A slow one is looked at again after the turn. */
      const missing = (servers: { name: string; status: string; error?: string }[]) => {
        for (const s of servers) if (waiting.has(s.name) && s.status !== 'pending') {
          waiting.delete(s.name);
          if (s.status !== 'connected') o.onEvent({ type: 'notice', text: `Working without the tool server ${s.name}: ${s.error ?? 'it did not start'}. Test it under Roles, Outside tools.` });
        }
      };
      let reason = 'Claude Code stopped unexpectedly.';
      let begun: { input_tokens: number; cache_read_input_tokens: number | null; cache_creation_input_tokens: number | null } | undefined;
      let sum: Usage = { input: 0, cached: 0, output: 0 };
      try {
        for await (const m of q) {
          if (m.type === 'system' && m.subtype === 'init') {
            if (o.forkId && m.session_id === o.forkId) { q.close(); throw new Error('Claude did not create an independent session.'); }
            // Fail closed: personal tool servers must never reach an agent.
            const other = m.mcp_servers.find((s) => !(o.mcp && s.name === 'orvyn') && !Object.hasOwn(granted, s.name));
            if (other) { q.close(); throw new Error(`Stopped: Claude Code loaded the tool server ${other.name}, which Orvyn did not allow.`); }
            if (m.mcp_servers.some((s) => s.name === 'orvyn' && s.status === 'failed')) { q.close(); throw new Error("Stopped: Claude Code could not reach Orvyn's tools."); }
            missing(m.mcp_servers);
            o.onEvent({ type: 'session', id: m.session_id });
          }
          else if (m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') o.onEvent({ type: 'delta', text: m.event.delta.text });
          else if (m.type === 'stream_event' && m.event.type === 'message_start') begun = m.event.message.usage;
          else if (m.type === 'stream_event' && m.event.type === 'message_delta') {
            const u = m.event.usage, cached = u.cache_read_input_tokens ?? begun?.cache_read_input_tokens ?? 0;
            sum = { input: sum.input + (u.input_tokens ?? begun?.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? begun?.cache_creation_input_tokens ?? 0) + cached, cached: sum.cached + cached, output: sum.output + u.output_tokens };
            // After any other reason the turn is over anyway, and its exact usage comes next.
            if (m.event.delta.stop_reason === 'tool_use') o.onEvent({ type: 'spending', usage: sum });
          } else if (m.type === 'assistant') {
            for (const b of m.message.content) {
              if (b.type === 'text' && b.text.trim()) o.onEvent({ type: 'text', text: b.text });
              if (b.type === 'tool_use') {
                const summary = describe(b.name, b.input as Record<string, any>);
                names.set(b.id, summary);
                o.onEvent({ type: 'tool', id: b.id, summary, state: 'started' });
              }
            }
          } else if (m.type === 'user' && Array.isArray(m.message.content)) {
            for (const b of m.message.content) {
              if (b.type !== 'tool_result') continue;
              o.onEvent({ type: 'tool', id: b.tool_use_id, summary: names.get(b.tool_use_id) ?? 'Tool', state: b.is_error ? 'failed' : 'ok', output: resultText(b.content) });
              names.delete(b.tool_use_id);
            }
          } else if (m.type === 'result') {
            if (waiting.size) void q.mcpServerStatus().then(missing, () => {});
            const u = m.usage;
            sum = { input: 0, cached: 0, output: 0 };
            o.onEvent({ type: 'usage', usage: { input: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, cached: u.cache_read_input_tokens, output: u.output_tokens } });
            const ok = m.subtype === 'success' && !m.is_error;
            // Claude reports a requested interrupt exactly like a failure, so remember who asked.
            o.onEvent({ type: 'turn_ended', outcome: interrupted ? 'interrupted' : ok ? 'completed' : 'failed', error: m.subtype === 'success' ? m.result : m.errors.join('\n') || m.subtype });
            interrupted = false;
          }
        }
      } catch (e) { reason = (e as Error).message; }
      if (!closed) o.onEvent({ type: 'closed', reason });
    })();

    return {
      async send(text) { interrupted = false; outbox.push(text); wake(); },
      async interrupt() { interrupted = true; await q.interrupt(); },
      close() { closed = true; wake(); q.close(); },
    };
  },
};
