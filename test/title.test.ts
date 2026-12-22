import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { asked, headline } from '../src/shared/title.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { Titles } from '../src/server/titles.ts';
import { tempRepo } from '../spikes/shared.ts';
import { fakeAdapter } from './fake.ts';

test('a title keeps the point of a message and drops the rest', () => {
  assert.equal(headline('ok so can u fix the cart total, also the logo is ugly'), 'Fix the cart total');
  assert.equal(headline('Update v1.2 docs. Then ship it.'), 'Update v1.2 docs');
  assert.equal(headline('Node.js crashes on start'), 'Node.js crashes on start');
  assert.equal(headline('Actually-running jobs never stop'), 'Actually-running jobs never stop');
  assert.equal(headline('ok'), '');
  const long = headline('Move every price in the shop to whole cents before the next release goes out to people');
  assert.equal(long, 'Move every price in the shop to whole cents before the next…');
});

test('text a program wrote is not something the user asked', () => {
  assert.equal(asked('<system-reminder>\nBe quick.\n</system-reminder>\nFix the tests'), 'Fix the tests');
  assert.equal(asked('<agent-message from="x">done</agent-message>'), '');
  assert.equal(asked('This session is being continued from another one.\nIt says "## My request for Codex:" somewhere.\n## My request for Codex:\nno'), '');
  assert.equal(asked('# Files mentioned by the user:\n## a.png\n\n## My request for Codex:\nMatch this picture'), 'Match this picture');
  assert.equal(asked('Make a <div> wider'), 'Make a <div> wider');
});

async function setup(reply: () => Promise<string>) {
  const home = mkdtempSync(join(tmpdir(), 'orvyn-home-'));
  const db = openDb(join(home, 'orvyn.db')), claude = fakeAdapter('claude'), codex = fakeAdapter('codex');
  const heard: string[] = [];
  claude.adapter.ask = async (_, text) => { heard.push(text); return reply(); };
  const adapters = { claude: claude.adapter, codex: codex.adapter };
  const engine = new Engine({ db, home, adapters });
  await engine.openProject(realpathSync(tempRepo({ 'a.txt': 'a\n' })), '');
  return { engine, titles: new Titles({ db, engine, adapters }), heard };
}

test('work is named once, again when it has grown, and never from nothing', async () => {
  let n = 0;
  const { titles, heard } = await setup(async () => `1. Name number ${++n}\nnonsense\n9. Nobody asked`);
  assert.deepEqual(await titles.name('claude', [{ key: 's', size: 1, text: 'a' }]), { s: 'Name number 1' });
  assert.deepEqual(await titles.name('claude', [{ key: 's', size: 1, text: 'a' }]), { s: 'Name number 1' });
  assert.deepEqual(await titles.name('claude', [{ key: 's', size: 0, text: 'a' }]), { s: 'Name number 1' });
  assert.equal(heard.length, 1);
  assert.deepEqual(await titles.name('claude', [{ key: 's', size: 2, text: 'ab' }]), { s: 'Name number 2' });
});

test('a failed naming is not kept, and secrets do not reach the model', async () => {
  let down = true;
  const { titles, heard } = await setup(async () => { if (down) throw new Error('offline'); return '1. Rotate the key'; });
  const item = { key: 's', size: 1, text: 'use sk-ant-REDACTED please' };
  assert.deepEqual(await titles.name('claude', [item]), {});
  down = false;
  assert.deepEqual(await titles.name('claude', [item]), { s: 'Rotate the key' });
  assert(!heard.join().includes('abcdefghijklmnop'));
});

test('an agent starts with its first words as a title and gets a better one', async () => {
  const { engine } = await setup(async () => '1. Speed up the orders page');
  const id = await engine.createAgent({ provider: 'claude', model: 'm', task: 'hey can u make the orders page faster' });
  assert.equal(engine.agent(id).title, 'Make the orders page faster');
  for (let i = 0; i < 200 && engine.agent(id).title.startsWith('Make'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(engine.agent(id).title, 'Speed up the orders page');
  assert.equal(engine.agent(id).task, 'hey can u make the orders page faster');
});
