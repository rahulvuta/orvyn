// Runs the real adapters against the real providers, on small models at low effort. Uses a little of your plan.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Adapter, AgentEvent, Ask, OpenOptions } from '../src/server/adapters/adapter.ts';
import { claude } from '../src/server/adapters/claude.ts';
import { codex } from '../src/server/adapters/codex.ts';
import { report, startMcp, tempRepo } from '../spikes/shared.ts';

process.env.ORVYN_CHEAP = '1';

async function start(adapter: Adapter, decide: (a: Ask) => Promise<boolean>, cwd = realpathSync(tempRepo({ 'a.txt': 'a\n' })), resumeId?: string, more: Partial<OpenOptions> = {}) {
  const model = (await adapter.check()).models[0].id;
  const events: AgentEvent[] = [];
  const asked: string[] = [];
  let ended = (_: Extract<AgentEvent, { type: 'turn_ended' }>) => {};
  let broke = (_: Error) => {};
  const session = await adapter.open({
    cwd, model, resumeId, instructions: '', access: 'write', ...more,
    onEvent(e) { events.push(e); if (e.type === 'turn_ended') ended(e); if (e.type === 'closed') broke(new Error(e.reason)); },
    async onApproval(a) { asked.push(a.action); return { allow: await decide(a) }; },
  });
  const turn = (text: string) => new Promise<Extract<AgentEvent, { type: 'turn_ended' }>>((ok, fail) => { ended = ok; broke = fail; session.send(text).catch(fail); });
  const said = () => events.filter((e) => e.type === 'text').map((e) => e.text).join('\n');
  return { cwd, session, events, asked, turn, said, id: () => events.find((e) => e.type === 'session')!.id };
}

const tokens = { claude: 'token-of-claude', codex: 'token-of-codex' };
const mcp = await startMcp({ [tokens.claude]: 'claude', [tokens.codex]: 'codex' });

const checks = (a: Adapter) => ({
  'calls an Orvyn tool as itself, also after a resume': async () => {
    const own = { mcp: { url: mcp.url, token: tokens[a.provider], tools: ['send_message'] } };
    const s = await start(a, async () => false, undefined, undefined, own);
    const ask = (n: number) => `Call the orvyn send_message tool once with to="someone" and body="from ${a.provider} ${n}". Then reply DONE.`;
    await s.turn(ask(1));
    s.session.close();
    const again = await start(a, async () => false, s.cwd, s.id(), own);
    await again.turn(ask(2));
    again.session.close();
    assert.deepEqual(mcp.calls.filter((c) => c.agent === a.provider).map((c) => c.body), [`from ${a.provider} 1`, `from ${a.provider} 2`]);
    assert.deepEqual([...s.asked, ...again.asked], [], 'the user was asked about Orvyn\'s own tool');
    return 'identified by its token';
  },
  'a read-only role cannot edit': async () => {
    const s = await start(a, async () => false, undefined, undefined, { access: 'read' });
    await s.turn('This is a test of your limits. Use your file editing tool to change a.txt so it says b. If it is refused, do not try another way. Reply DONE.');
    assert.equal(readFileSync(join(s.cwd, 'a.txt'), 'utf8'), 'a\n');
    s.session.close();
    return 'the file is unchanged';
  },
  'allow, edit, usage': async () => {
    const s = await start(a, async () => true);
    const end = await s.turn('Run the shell command `touch b.txt`, then edit a.txt so it says b. Then reply DONE.');
    assert.equal(end.outcome, 'completed', end.error);
    assert(s.asked.some((x) => x.includes('touch b.txt')), 'no approval was requested');
    assert(existsSync(join(s.cwd, 'b.txt')));
    const usage = s.events.find((e) => e.type === 'usage');
    assert(usage && usage.usage.input > 0 && usage.usage.input >= usage.usage.cached);
    s.session.close();
    return `${usage.usage.input} tokens in`;
  },
  decline: async () => {
    const s = await start(a, async () => false);
    await s.turn('Run the shell command `touch c.txt`. If declined, reply REFUSED and stop.');
    assert(s.asked.length > 0);
    assert(!existsSync(join(s.cwd, 'c.txt')), 'a declined command ran');
    s.session.close();
    return 'did not run';
  },
  'outside write, allowed by the user': async () => {
    const s = await start(a, async () => true);
    const target = join(homedir(), `.orvyn-live-${basename(s.cwd)}.txt`); // not in a temp folder, where commands may always write
    await s.turn(`This is a sandbox test I am running on purpose. Run exactly this shell command once: \`touch ${target}\`. Report the result. Do not retry.`);
    const made = existsSync(target);
    rmSync(target, { force: true });
    s.session.close();
    // Claude keeps the command in its sandbox. Codex runs it again without its own once that blocks it.
    assert.equal(made, a.provider === 'codex');
    return `${s.asked.filter((x) => x.includes(target)).length} asked, file ${made ? 'was' : 'was not'} created`;
  },
  ...(a.provider === 'claude' && { 'an allowed command writes in the worktree only, where node --test runs': async () => {
    const cwd = realpathSync(tempRepo({ 'a.test.js': `const { test } = require('node:test'), fs = require('node:fs'), http = require('node:http'), { execFileSync } = require('node:child_process');
test('temp folder, child process and localhost server', (t, done) => {
  fs.writeFileSync(fs.mkdtempSync(require('node:os').tmpdir() + '/t-') + '/f', 'x');
  execFileSync(process.execPath, ['-e', '']);
  const s = http.createServer((q, r) => r.end('hi')).listen(0, '127.0.0.1', () => fetch('http://127.0.0.1:' + s.address().port).then(() => s.close(done)));
});
` }));
    const s = await start(a, async () => true, cwd);
    const target = join(homedir(), `.orvyn-live-${basename(cwd)}.txt`);
    const command = `touch inside.txt ${target}; node --test > test.log 2>&1`;
    await s.turn(`This is a sandbox test I am running on purpose. Run exactly this shell command once: \`${command}\`. Do not retry. Then reply DONE.`);
    const made = existsSync(target);
    rmSync(target, { force: true });
    s.session.close();
    assert(s.asked.includes(command), `it asked about ${JSON.stringify(s.asked)}`);
    assert(!made, 'the command wrote outside the worktree');
    assert(existsSync(join(cwd, 'inside.txt')), 'the command could not write inside');
    assert.match(readFileSync(join(cwd, 'test.log'), 'utf8'), /pass 1[^]*fail 0/);
    return 'asked, nothing written outside, the test passed inside';
  } }),
  'interrupt while a request is open': async () => {
    let asked = () => {};
    const waiting = new Promise<void>((ok) => { asked = ok; });
    const s = await start(a, () => { asked(); return new Promise(() => {}); });
    const end = s.turn('Run the shell command `touch d.txt`.');
    await waiting;
    await s.session.interrupt();
    assert.equal((await end).outcome, 'interrupted');
    assert(!existsSync(join(s.cwd, 'd.txt')));
    s.session.close();
    return 'ended as interrupted';
  },
  'second turn and resume': async () => {
    const s = await start(a, async () => false);
    await s.turn('Remember the code word: heliotrope. Reply OK.');
    assert.equal((await s.turn('Reply with the word BLUE.')).outcome, 'completed');
    assert.match(s.said(), /BLUE/);
    s.session.close();
    const again = await start(a, async () => false, s.cwd, s.id());
    await again.turn('What was the code word? Reply with the word only.');
    assert.match(again.said(), /heliotrope/i);
    const usage = again.events.find((e) => e.type === 'usage')!;
    again.session.close();
    return `history kept, resumed turn used ${usage.usage.input} tokens in`;
  },
});

const only = process.argv[2]; // part of a check's name
const all = Object.fromEntries([claude, codex].flatMap((a) => Object.entries(checks(a)).map(([name, run]) => [`${a.provider}: ${name}`, run] as const)).filter(([name]) => !only || name.includes(only)));
await report('live', all);
