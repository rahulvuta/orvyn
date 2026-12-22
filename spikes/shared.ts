import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=orvyn', '-c', 'user.email=orvyn@localhost', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });

export function tempRepo(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'orvyn-'));
  git(dir, 'init', '-q', '-b', 'main');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'base');
  return dir;
}

export type Call = { agent: string; to: string; body: string };

/** Local MCP server. The bearer token, never a tool argument, says which agent is calling. */
export async function startMcp(tokens: Record<string, string>) {
  const calls: Call[] = [];
  const server = http.createServer(async (req, res) => {
    const token = (req.headers.authorization ?? '').replace('Bearer ', '');
    const agent = Object.hasOwn(tokens, token) ? tokens[token] : undefined;
    if (!agent) return void res.writeHead(401).end();
    const mcp = new McpServer({ name: 'orvyn', version: '0.0.0' });
    mcp.registerTool(
      'send_message',
      { description: 'Send a message to another Orvyn agent', inputSchema: { to: z.string(), body: z.string() } },
      async (args) => {
        calls.push({ agent, ...args });
        return { content: [{ type: 'text', text: 'delivered' }] };
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { void transport.close(); void mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  server.unref(); // never keep a finished check alive
  return { calls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
}

/** Thrown when a provider is unusable until the user acts, such as signing in. */
export class Blocked extends Error {}

/** Runs checks side by side. Exit code: 0 all passed, 1 something failed, 2 only blocked. */
export async function report(provider: string, checks: Record<string, () => Promise<string>>) {
  const results = await Promise.all(Object.entries(checks).map(async ([name, run]) => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error('timed out after 60s')), 60_000); });
    try {
      return { name, state: 'PASS', note: await Promise.race([run(), timeout]) };
    } catch (e) {
      return { name, state: e instanceof Blocked ? 'BLOCKED' : 'FAIL', note: (e as Error).message };
    } finally { clearTimeout(timer); }
  }));
  for (const r of results) console.log(`${r.state.padEnd(8)}${provider} ${r.name}: ${r.note}`);
  process.exit(results.some((r) => r.state === 'FAIL') ? 1 : results.some((r) => r.state === 'BLOCKED') ? 2 : 0);
}
