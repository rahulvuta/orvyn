// What the two stand-in programs share. They speak the providers' real formats, start real tool servers and use no model.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const say = (m) => process.stdout.write(JSON.stringify(m) + '\n');
export const lines = (on) => createInterface({ input: process.stdin }).on('line', (l) => void on(JSON.parse(l))).on('close', () => process.exit(0));
export const note = (what) => { if (process.env.STANDIN_LOG) appendFileSync(process.env.STANDIN_LOG, JSON.stringify(what) + '\n'); };

export async function connect({ command, args, env, url, headers }) {
  const client = new Client({ name: 'stand-in', version: '0' });
  await client.connect(command ? new StdioClientTransport({ command, args, env, stderr: 'ignore' }) : new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

/** A message holding `call docs add {"a":1}` makes the agent do that. */
export const wanted = (text) => { const m = /call ([\w-]+) (\w+) (\{.*?\})/.exec(text); return m && { server: m[1], tool: m[2], input: JSON.parse(m[3]) }; };
