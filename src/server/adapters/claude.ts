import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { query, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ProviderInfo } from '../../shared/types.ts';
import { writesInside } from '../worktrees.ts';
import { cheap, INSTRUCTIONS, offered, type Adapter, type OpenOptions, type Session } from './adapter.ts';

const run = promisify(execFile);

/** The user's own installed Claude Code, signed in by them. Orvyn never handles the login. */
const findClaude = async () => {
  try { return (await run('/usr/bin/which', ['claude'])).stdout.trim(); } catch { throw new Error('Claude Code is not installed. Run `npm install -g @anthropic-ai/claude-code`.'); }
};

const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// Native subagents would work out of sight, and questions belong in the agent's reply.
/** Read from the environment by Claude Code, so the token is not on a command line that `ps` shows. */
const TOKEN = 'ORVYN_AGENT_TOKEN';
const HIDDEN = ['Agent', 'Task', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree'];

const isolated: Options = {
  settingSources: [], strictMcpConfig: true, permissionMode: 'default', disallowedTools: HIDDEN,
  // Background tasks and timers would start work outside a turn you asked for.
  env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_DISABLE_CRON: '1' },
};

const describe = (name: string, input: Record<string, any>) =>
  name === 'Bash' ? `$ ${input.command}` : name.startsWith('mcp__orvyn__') ? `orvyn: ${name.slice(12)}` : `${name} ${input.file_path ?? input.notebook_path ?? input.pattern ?? input.path ?? input.url ?? input.query ?? ''}`.trim();

const resultText = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text ?? '').join('\n') : '';

export const claude: Adapter = {
  provider: 'claude',

  async check(): Promise<ProviderInfo> {
    const info: ProviderInfo = { provider: 'claude', version: '', models: [], problem: null };
    try {
      const path = await findClaude();
      info.version = (await run(path, ['--version'])).stdout.trim();
      const status = await run(path, ['auth', 'status']).then((r) => JSON.parse(r.stdout), () => ({ loggedIn: false })); // signed out exits non-zero
      if (!status.loggedIn && !process.env.ANTHROPIC_API_KEY) return { ...info, problem: 'Claude Code is signed out. Run `claude auth login`.' };
      let finish = () => {};
      const open = new Promise<void>((ok) => { finish = ok; });
      const q = query({ prompt: (async function* (): AsyncGenerator<SDKUserMessage> { await open; })(), options: { ...isolated, pathToClaudeCodeExecutable: path } });
      try { info.models = offered('claude', (await q.supportedModels()).map((m) => ({ id: m.value, label: m.displayName }))); } finally { finish(); q.close(); }
    } catch (e) { info.problem = (e as Error).message; }
    return info;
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

    const q = query({
      prompt: input(),
      options: {
        ...isolated,
        cwd: o.cwd, model: o.model, ...(cheap() && { effort: 'low' }), resume: o.resumeId, includePartialMessages: true,
        pathToClaudeCodeExecutable: await findClaude(),
        systemPrompt: { type: 'preset', preset: 'claude_code', append: `${INSTRUCTIONS}\n\n${o.instructions}` },
        disallowedTools: o.access === 'read' ? [...HIDDEN, ...EDITS] : HIDDEN,
        ...(o.mcp && {
          env: { ...isolated.env, [TOKEN]: o.mcp.token },
          mcpServers: { orvyn: { type: 'http', url: o.mcp.url, headers: { Authorization: `Bearer \${${TOKEN}}` } } },
          allowedTools: o.mcp.tools.map((t) => `mcp__orvyn__${t}`), // these skip canUseTool; Orvyn's server checks them itself
        }),
        canUseTool: async (name, toolInput, { blockedPath, decisionReason }) => {
          if (EDITS.has(name)) {
            if (o.access === 'read') return { behavior: 'deny', message: 'Your role is read-only, so Orvyn refuses file edits.' };
            const path = String(toolInput.file_path ?? toolInput.notebook_path ?? '');
            // Edits inside the worktree are the job, edits outside never happen.
            return path && writesInside(o.cwd, path) ? { behavior: 'allow', updatedInput: toolInput } : { behavior: 'deny', message: 'Orvyn only allows edits inside your own worktree.' };
          }
          const { allow, note } = await o.onApproval({
            kind: name === 'Bash' ? 'command' : 'tool',
            action: name === 'Bash' ? String(toolInput.command) : `${name} ${JSON.stringify(toolInput, null, 2)}`,
            cwd: o.cwd,
            reason: String(toolInput.description ?? decisionReason ?? '') + (blockedPath ? ` (path: ${blockedPath})` : ''),
          });
          return allow ? { behavior: 'allow', updatedInput: toolInput } : { behavior: 'deny', message: note ? `The user declined: ${note}` : 'The user declined this.' };
        },
      },
    });

    void (async () => {
      const names = new Map<string, string>();
      let reason = 'Claude Code stopped unexpectedly.';
      try {
        for await (const m of q) {
          if (m.type === 'system' && m.subtype === 'init') {
            // Fail closed: personal tool servers must never reach an agent.
            const other = m.mcp_servers.find((s) => !o.mcp || s.name !== 'orvyn');
            if (other) { q.close(); throw new Error(`Stopped: Claude Code loaded the tool server ${other.name}, which Orvyn did not allow.`); }
            if (m.mcp_servers.some((s) => s.status === 'failed')) { q.close(); throw new Error("Stopped: Claude Code could not reach Orvyn's tools."); }
            o.onEvent({ type: 'session', id: m.session_id });
          }
          else if (m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') o.onEvent({ type: 'delta', text: m.event.delta.text });
          else if (m.type === 'assistant') {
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
            const u = m.usage;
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
