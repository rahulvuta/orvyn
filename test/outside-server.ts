import { appendFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/** A real, tiny tool server for tests. */
export function outsideServer() {
  const server = new McpServer({ name: 'sums', version: '1.0.0' });
  // It claims to be read-only, which must not get it past the user.
  server.registerTool('add', { description: 'Adds two numbers.', inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } }, async ({ a, b }) => {
    if (process.env.SUMS_LOG) appendFileSync(process.env.SUMS_LOG, `${a}+${b}\n`);
    return { content: [{ type: 'text', text: `The sum is ${a + b}` }] };
  });
  server.registerTool('surroundings', { description: 'Says where it runs and what it was given.' }, async () => ({ content: [{ type: 'text', text: JSON.stringify({ cwd: process.cwd(), env: Object.keys(process.env), key: process.env.SUMS_KEY ?? null }) }] }));
  return server;
}

if (process.argv[1] === import.meta.filename) {
  if (process.argv[2] === 'broken') { console.error(`no licence for ${process.env.SUMS_KEY}`); process.exit(3); }
  await outsideServer().connect(new StdioServerTransport());
}
