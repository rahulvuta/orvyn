import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';

// Claude Code and Codex start this in the user's own sessions. It passes questions on to the running Orvyn, so no token
// has to stand in their settings. In a project that is not connected it has no tools and costs the session nothing.

const home = process.argv[2];
type Access = { url: string; token: string; tools: Tool[] };

/** The project this session is in. A worktree counts as the repository it belongs to. */
const projects = (() => {
  const git = (...args: string[]) => { try { return execFileSync('git', ['rev-parse', '--path-format=absolute', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  return [git('--show-toplevel'), dirname(git('--git-common-dir'))];
})();

/** Read each time, so that disconnecting works at once. */
function access(): Access | null {
  for (const p of projects) try { return JSON.parse(readFileSync(join(home, 'guests', `${createHash('sha256').update(p).digest('hex').slice(0, 16)}.json`), 'utf8')); } catch { /* not this one */ }
  return null;
}

const say = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] });
const server = new Server({ name: 'orvyn', version: '0.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: access()?.tools ?? [] }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const a = access();
  if (!a) return say('This project is no longer connected to Orvyn. Go on without it.');
  const client = new Client({ name: 'orvyn-bridge', version: '0.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(a.url), { requestInit: { headers: { Authorization: `Bearer ${a.token}` } } }));
    return await client.callTool(params) as ReturnType<typeof say>;
  } catch (e) {
    const { message, cause } = e as Error & { cause?: { code?: string } };
    return say(cause?.code === 'ECONNREFUSED' ? 'Orvyn is not running, so its code graph cannot be asked. Go on without it.' : `Orvyn did not answer: ${message}. Go on without it.`);
  } finally { await client.close(); }
});
await server.connect(new StdioServerTransport());
