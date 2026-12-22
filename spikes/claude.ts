import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { query, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { Blocked, report, startMcp, tempRepo } from './shared.ts';

// The user's own installed Claude Code, signed in by them. Orvyn never handles the login.
const claude = execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim();
const signedIn = (() => {
  try { return JSON.parse(execFileSync(claude, ['auth', 'status'], { encoding: 'utf8', stdio: 'pipe' })).loggedIn === true; }
  catch { return false; } // signed out exits non-zero
})();
const ready = () => { if (!signedIn && !process.env.ANTHROPIC_API_KEY) throw new Blocked('signed out. Run `claude auth login`'); };

const mcp = await startMcp({ 'claude-token': 'agent-claude' });

async function run(cwd: string, prompt: string, extra: Options = {}, allow = true) {
  ready();
  const asked: string[] = [];
  let servers: string[] = [];
  const options: Options = {
    cwd, pathToClaudeCodeExecutable: claude, settingSources: [], strictMcpConfig: true, maxTurns: 6,
    mcpServers: { orvyn: { type: 'http', url: mcp.url, headers: { Authorization: 'Bearer claude-token' } } },
    allowedTools: ['mcp__orvyn__send_message'],
    canUseTool: async (name, input) => {
      asked.push(name);
      return allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user declined.' };
    },
    ...extra,
  };
  for await (const m of query({ prompt, options })) {
    if (m.type === 'system' && m.subtype === 'init') servers = m.mcp_servers.map((s) => s.name);
    if (m.type !== 'result') continue;
    assert(m.subtype === 'success' && !m.is_error, m.subtype === 'success' ? m.result : m.subtype);
    return { asked, servers, text: m.result, usage: m.usage, sessionId: m.session_id };
  }
  throw new Error('ended without a result');
}

await report('claude', {
  'approve + orvyn tool + usage': async () => {
    const cwd = tempRepo({ 'a.txt': 'a\n' });
    const r = await run(cwd, 'Do exactly two things: 1) run the shell command `touch b.txt` 2) call the orvyn send_message tool with to="codex" body="hello". Then reply DONE.');
    assert(r.asked.includes('Bash'), 'no approval was requested');
    assert(existsSync(join(cwd, 'b.txt')), 'approved command did not run');
    assert.deepEqual(mcp.calls, [{ agent: 'agent-claude', to: 'codex', body: 'hello' }]);
    assert.deepEqual(r.servers, ['orvyn'], 'the agent could reach other tool servers');
    return `${r.usage.input_tokens + r.usage.cache_read_input_tokens + r.usage.cache_creation_input_tokens} input tokens (${r.usage.cache_read_input_tokens} cached)`;
  },
  decline: async () => {
    const cwd = tempRepo({ 'a.txt': 'a\n' });
    const r = await run(cwd, 'Run `touch c.txt`. If refused, reply REFUSED and stop.', {}, false);
    assert(r.asked.length > 0, 'no approval was requested');
    assert(!existsSync(join(cwd, 'c.txt')), 'declined command ran');
    return 'command did not run';
  },
  interrupt: async () => {
    ready();
    let finish = () => {};
    const open = new Promise<void>((done) => { finish = done; });
    async function* input(): AsyncGenerator<SDKUserMessage> {
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'Write a 1500 word essay about graphs. Do not use tools.' } };
      await open; // interrupt() only works while the input stream is open
    }
    const q = query({ prompt: input(), options: { cwd: tempRepo({ 'a.txt': 'a\n' }), pathToClaudeCodeExecutable: claude, settingSources: [], strictMcpConfig: true, includePartialMessages: true } });
    let sent = false;
    for await (const m of q) {
      if (m.type === 'stream_event' && !sent) { sent = true; await q.interrupt(); }
      if (m.type === 'result') {
        finish();
        assert(sent, `ended before it could be interrupted: ${m.subtype}`);
        return `turn ended as ${m.subtype}`;
      }
    }
    throw new Error('ended without a result');
  },
  'resume in a new process': async () => {
    const cwd = tempRepo({ 'a.txt': 'a\n' });
    const first = await run(cwd, 'Remember the code word: heliotrope. Reply OK.');
    const second = await run(cwd, 'What was the code word? Reply with the word only.', { resume: first.sessionId });
    assert.match(second.text, /heliotrope/i);
    return 'history kept';
  },
});
