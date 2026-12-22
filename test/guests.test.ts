import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Guests } from '../src/shared/guests.ts';
import { Guests as Access } from '../src/server/guests.ts';
import { getContext } from '../src/server/context.ts';
import { graphTools } from '../src/server/graph-tools.ts';
import { predict } from '../src/server/impact.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { setup } from './service.ts';

/** Both programs, as far as connecting needs them. */
function programs() {
  const added: Record<string, string[]> = {}; const ran: string[][] = [];
  const cli = async (command: string, args: string[]) => {
    if (args[1] === 'add') { ran.push([command, ...args]); added[command] = args; return ''; }
    if (added[command]) return added[command].join(' ');
    throw Object.assign(new Error('failed'), { stderr: `No MCP server named "orvyn-graph".` });
  };
  return { added, ran, cli };
}
const shop = async () => {
  const p = programs(), t = await setup({ shop: true, cli: p.cli });
  await t.graph.refresh();
  const look = async () => await t.guests.routes('GET', ['guests'], {}) as Guests;
  const connect = async (steps: string[], seen?: string) => await t.guests.routes('POST', ['guests', 'connect'], { steps, seen: seen ?? (await look()).seen }) as Guests;
  const token = () => JSON.parse(readFileSync(join(t.home, 'guests', readdirSync(join(t.home, 'guests'))[0]), 'utf8')).token as string;
  return { ...t, ...p, look, open: t.connect, connect, token };
};
const all = (dir: string) => git(dir, 'status', '--porcelain', '-uall').trim();

test('nothing is written or run before the user agrees to exactly that', async () => {
  const t = await shop();
  writeFileSync(join(t.repo, 'CLAUDE.md'), '# Mine\n');
  const before = all(t.repo), s = await t.look();
  assert.deepEqual(s.steps.map((x) => [x.id, x.done, x.problem]), [['folder', false, ''], ['claude-md', false, ''], ['agents-md', false, ''], ['claude', false, ''], ['codex', false, '']]);
  assert.equal(s.connected, false);
  assert.equal(all(t.repo), before);
  assert.equal(t.ran.length, 0);

  writeFileSync(join(t.repo, 'AGENTS.md'), 'new\n');
  await assert.rejects(t.connect(['agents-md'], s.seen), /changed since you looked/);
  assert.equal(readFileSync(join(t.repo, 'AGENTS.md'), 'utf8'), 'new\n');

  const now = await t.connect(['claude-md', 'codex']);
  assert.equal(readFileSync(join(t.repo, 'CLAUDE.md'), 'utf8'), `# Mine\n\n${s.steps[1].text}`);
  assert.equal(readFileSync(join(t.repo, 'AGENTS.md'), 'utf8'), 'new\n', 'not ticked');
  assert.ok(!existsSync(join(t.repo, '.orvyn')));
  assert.deepEqual(t.ran.map((r) => r.slice(0, 5)), [['codex', 'mcp', 'add', 'orvyn-graph', '--']]);
  assert.deepEqual(now.steps.map((x) => x.done), [false, true, false, false, true]);
  await t.connect(['claude-md', 'codex', 'folder']);
  assert.equal(readFileSync(join(t.repo, 'CLAUDE.md'), 'utf8').match(/<!-- orvyn -->/g)!.length, 1);
  assert.deepEqual(readdirSync(join(t.repo, '.orvyn')).sort(), ['links.json', 'notes.md', 'settings.json']);
  assert.deepEqual((await t.look()).problems, []);
  assert.doesNotMatch(JSON.stringify([t.ran, await t.look()]), new RegExp(t.token()), 'the token is shown nowhere');
  assert.equal(git(t.repo, 'grep', '--untracked', '-c', '.', '--', '.orvyn').includes(t.token()), false);
  assert.equal(statSync(join(t.home, 'guests', readdirSync(join(t.home, 'guests'))[0])).mode & 0o777, 0o600);
});

test('a session outside may only read, only this project, and only until it is disconnected', async () => {
  const t = await shop();
  await t.connect([]);
  const token = t.token(), client = await t.open(token);
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), ['get_context', 'get_impact', 'query_graph']);
  const ask = async (name: string, args: Record<string, unknown>) => { const r = await client.callTool({ name, arguments: args }); return { ok: !r.isError, text: (r.content as { text: string }[])[0].text }; };
  assert.match((await ask('get_impact', { id: 'cartTotal' })).text, /src\/checkout\.ts#checkout/);
  assert.match((await ask('get_context', { task: 'change cartTotal' })).text, /cartTotal/);
  for (const name of ['record_note', 'submit_change', 'send_message', 'check_change']) assert.equal((await ask(name, { body: 'x', summary: 'x' })).ok, false, name);
  assert.equal((await t.look()).calls, 2);

  const mine = t.engine.project()!.path;
  await t.engine.openProject(tempRepo({ 'secret.ts': 'export const secret = 1;\n' }));
  const other = await ask('query_graph', { search: 'secret' });
  assert.equal(other.ok, false);
  assert.match(other.text, /another repository open/);
  await t.engine.openProject(mine);

  // After a restart, maybe on another port, the same token works and the helper finds the new address.
  const again = new Access({ engine: t.engine, db: t.db, home: t.home, url: 'http://127.0.0.1:9/mcp', tools: graphTools(t) });
  assert.equal(again.caller(`Bearer ${token}`), mine);
  const file = JSON.parse(readFileSync(join(t.home, 'guests', readdirSync(join(t.home, 'guests'))[0]), 'utf8'));
  assert.deepEqual([file.url, file.token], ['http://127.0.0.1:9/mcp', token]);

  await t.guests.routes('POST', ['guests', 'disconnect'], {});
  await assert.rejects(client.callTool({ name: 'query_graph', arguments: { search: 'cart' } }), /not valid/);
});

test('the helper finds the project, also from a worktree, and says so when Orvyn is closed', async () => {
  const t = await shop();
  await t.connect(['claude']);
  const command = t.ran[0].slice(t.ran[0].indexOf('--') + 1);
  const session = async (cwd: string) => {
    const client = new Client({ name: 'session', version: '0' });
    await client.connect(new StdioClientTransport({ command: command[0], args: command.slice(1), cwd }));
    return client;
  };
  const tree = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-tree-'))), 'w');
  git(t.repo, 'worktree', 'add', '-q', tree);
  const text = async (c: Client) => { const r = await c.callTool({ name: 'query_graph', arguments: { id: 'cartTotal' } }); return (r.content as { text: string }[])[0].text; };
  const [here, there, nowhere] = await Promise.all([session(t.repo), session(tree), session(tempRepo({ a: '' }))]);
  assert.equal((await here.listTools()).tools.length, 3);
  assert.match(await text(here), /src\/cart\.ts#cartTotal/);
  assert.match(await text(there), /src\/cart\.ts#cartTotal/);
  assert.deepEqual((await nowhere.listTools()).tools, [], 'a project that is not connected costs nothing');
  t.server.closeAllConnections();
  await new Promise((ok) => t.server.close(ok));
  assert.match(await text(here), /Orvyn is not running/);
  await Promise.all([here, there, nowhere].map((c) => c.close()));
});

test('links added and removed by hand override the graph and its predictions, and can be taken back', async () => {
  const t = await shop();
  const put = (links: object) => { mkdirSync(join(t.repo, '.orvyn'), { recursive: true }); writeFileSync(join(t.repo, '.orvyn/links.json'), JSON.stringify(links)); };
  const users = async () => { await t.graph.refresh(); return t.graph.links('src/cart.ts#cartTotal').filter((l) => l.direction === 'in' && l.kind !== 'tests').map((l) => `${l.kind} ${l.node!.id}`).sort(); };
  const before = await users(), seen = t.graph.view({ open: [], files: true });
  assert.deepEqual(before, ['calls src/checkout.ts#checkout', 'calls src/invoice.ts#invoice']);
  put({ add: [{ from: 'src/catalog.ts#findProduct', to: 'src/cart.ts#cartTotal' }, { from: 'src/gone.ts#x', to: 'src/cart.ts#cartTotal' }], remove: [{ from: 'src/invoice.ts', to: 'src/cart.ts#cartTotal' }] });
  assert.deepEqual(await users(), ['by-hand src/catalog.ts#findProduct', 'calls src/checkout.ts#checkout']);
  assert.notDeepEqual(t.graph.view({ open: [], files: true }), seen, 'the map shows it at once');

  const base = git(t.repo, 'rev-parse', 'HEAD').trim(), file = join(t.repo, 'src/cart.ts');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/cartTotal\(/, 'cartTotal(tax: number, '));
  git(t.repo, 'commit', '-qam', 'x');
  const head = git(t.repo, 'rev-parse', 'HEAD').trim();
  for (const graph of [undefined, t.graph.file]) assert.deepEqual(predict({ repo: t.repo, base, target: base, head, graph }).affected.filter((a) => a.steps === 1).map((a) => [a.id, a.link]).sort(), [['src/catalog.ts#findProduct', 'by-hand'], ['src/checkout.ts#checkout', undefined]]);
  git(t.repo, 'reset', '-q', '--hard', base);

  put({});
  assert.deepEqual(await users(), before);
});

test('the rest of the folder: files left out, notes, a budget, and mistakes', async () => {
  const t = await shop();
  mkdirSync(join(t.repo, '.orvyn'));
  const put = (name: string, body: string) => writeFileSync(join(t.repo, '.orvyn', name), body);
  put('settings.json', '{ "ignore": ["src/invoice.ts", "test/"] }');
  put('notes.md', '# About\n\n## Rounding\nsrc/cart.ts rounds half up, as the bank does.\n\n## Unrelated\nThe zebra.\n');
  await t.graph.refresh();
  assert.throws(() => t.graph.find('src/invoice.ts'), /not in the code graph/);
  assert.ok(t.graph.find('src/cart.ts'));
  const pack = await getContext(t, { task: 'look at src/cart.ts' });
  assert.deepEqual(pack.items.filter((i) => i.kind === 'note').map((i) => [i.name, i.reason]), [['Rounding', 'About src/cart.ts. The user wrote it in .orvyn/notes.md']]);
  put('settings.json', '{}');
  await t.graph.refresh();
  assert.ok(t.graph.find('src/invoice.ts'), 'it is back');

  put('links.json', '{ "add": [{ "from": 1 }] }');
  symlinkSync('/etc/hosts', join(t.repo, '.orvyn/x'));
  const { problems } = await t.look();
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^\.orvyn\/links\.json is not used\. add\.0\.from/);
});

test('a folder or file that leads out of the project is neither read nor written', async () => {
  const t = await shop(), away = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-away-')));
  writeFileSync(join(away, 'notes.md'), '## Private\ncart key\n');
  writeFileSync(join(away, 'rules.md'), 'theirs\n');
  symlinkSync(away, join(t.repo, '.orvyn'));
  symlinkSync(join(away, 'rules.md'), join(t.repo, 'CLAUDE.md'));
  const pack = await getContext(t, { task: 'cart' });
  assert.doesNotMatch(pack.text, /cart key/);
  await assert.rejects(t.connect(['folder']), /leads out of the project/);
  await assert.rejects(t.connect(['claude-md']), /leads out of the project/);
  assert.deepEqual(readdirSync(away).sort(), ['notes.md', 'rules.md']);
  assert.equal(readFileSync(join(away, 'rules.md'), 'utf8'), 'theirs\n');
});
