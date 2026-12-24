import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Adapter, OpenOptions } from '../src/server/adapters/adapter.ts';
import type { Provider } from '../src/shared/types.ts';

/** The two agents of the demo. Their edits are the patches in demo/patches, and their words are below. No model is asked. */
export const TASKS: Record<Provider, string> = {
  claude: 'Make cartTotal() return whole cents and update its callers',
  codex: 'Add shippingCost(): $5, free from $50, using cartTotal()',
};
const PLAIN = 'This is a demo with recorded agents, so they cannot answer or take new work. To run Orvyn with real agents, end the demo and run npm start.';
/** What Orvyn's answer holds once it has tested both together. */
const BROKEN = /break when they are combined[^]*a \$20 cart pays for shipping/;
const BLOCKED = /Your change #\d+ .* is blocked and did not land/;
/** How long a recording waits to hear of the break before it hands in without it. */
const PATIENCE_MS = 90_000;

type Recording = ReturnType<typeof recording>;

/** What a recording can do in one turn, through the same events and tools as a real agent. */
function recording(o: OpenOptions, signal: AbortSignal, pace: number) {
  let n = 0;
  const pause = (ms: number) => sleep(ms * pace, undefined, { signal });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    signal.throwIfAborted();
    const client = new Client({ name: 'orvyn-demo', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(o.mcp!.url), { requestInit: { headers: { Authorization: `Bearer ${o.mcp!.token}` } } }));
    try {
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content as { text: string }[])[0].text;
      if (r.isError) throw new Error(text);
      return text;
    } finally { await client.close(); }
  };
  const step = async <T>(summary: string, run: () => T | Promise<T>) => {
    const id = `recorded-${Date.now()}-${n++}`;
    o.onEvent({ type: 'tool', id, summary, state: 'started' });
    const result = await run();
    signal.throwIfAborted();
    o.onEvent({ type: 'tool', id, summary, state: 'ok', ...(typeof result === 'string' && { output: result }) });
    return result;
  };
  return {
    signal, pause, call,
    say: (text: string) => { signal.throwIfAborted(); o.onEvent({ type: 'text', text }); },
    tool: (name: string, args?: Record<string, unknown>) => step(`orvyn: ${name}`, () => call(name, args)),
    /** Makes the changes of one patch, a file at a time. */
    edit: async (patch: string, ms: number) => {
      const path = join(import.meta.dirname, 'patches', `${patch}.patch`);
      for (const [, file] of readFileSync(path, 'utf8').matchAll(/^diff --git a\/(\S+)/gm)) {
        await pause(ms);
        await step(`Edit ${file}`, () => { execFileSync('git', ['apply', `--include=${file}`, path], { cwd: o.cwd }); });
      }
    },
    /** Asks until Orvyn reports the break, or `give` says to stop. An agent hears of it with the answer of check_change. */
    heard: (give: () => boolean) => step('orvyn: check_change', async () => {
      let answer = '';
      for (const end = Date.now() + PATIENCE_MS; Date.now() < end && !give();) {
        answer = await call('check_change').catch((e) => e.message);
        if (BROKEN.test(answer)) break;
        await sleep(700, undefined, { signal });
      }
      return answer;
    }).then((answer) => BROKEN.test(answer)),
  };
}

/** The recorded Claude Code and Codex. The first agent of each provider plays the story; any other says that it is a recording. */
export function recordedAgents(pace: number): Record<Provider, Adapter> {
  /** Set once a recording will hand nothing in, so that the other does not wait for it. */
  const gone: Record<Provider, boolean> = { claude: false, codex: false };
  // Codex hands in only after Claude, so that the change that passes is first in line.
  const claudeOver = Promise.withResolvers<void>();

  const hear = async (r: Recording, other: Provider, warned: string) => {
    if (!await r.heard(() => gone[other])) return r.say('Orvyn has not reported a break, so this recording hands in now.');
    r.say(warned);
    await r.pause(10_000);
  };

  const stories: Record<Provider, { work(r: Recording): Promise<void>; fix?(r: Recording): Promise<void> }> = {
    claude: {
      async work(r) {
        r.say('I will make cartTotal() return whole cents and update the code that uses it.');
        await r.edit('cents', 2000);
        r.say('cartTotal() returns cents now. The receipt and the invoice still show dollars.');
        await hear(r, 'codex', 'Orvyn warned me: with Codex 1’s shipping, a $20 cart would ship free. I am a recording, so I hand in anyway, to show you what happens.');
        await r.tool('submit_change', { summary: 'Make cartTotal() return whole cents' });
        r.say('Handed in. Landing it is up to you.');
      },
    },
    codex: {
      async work(r) {
        r.say('I will add shippingCost(): $5, free from $50, using cartTotal().');
        await r.edit('shipping', 3500);
        r.say('Shipping is added, with a test for a $20 and a $60 cart.');
        await hear(r, 'claude', 'Orvyn warned me: with Claude 1’s cents, a $20 cart would ship free. I am a recording, so I hand in anyway, to show you what happens.');
        // Not forever: Claude may have been stopped before it ever began.
        await Promise.race([claudeOver.promise, sleep(PATIENCE_MS, undefined, { signal: r.signal })]);
        await r.tool('submit_change', { summary: 'Add shipping, free from $50' });
        r.say('Handed in. It is tested together with Claude 1’s change once that has landed.');
      },
      async fix(r) {
        r.say('Blocked: a $20 cart now ships free. shippingCost() still compares with 50, but the total is in cents.');
        // Long enough to open the blocked change and read why.
        await r.pause(12_000);
        await r.edit('fix', 1000);
        r.say('It compares with 5000 cents now. The tests are unchanged.');
        await r.tool('check_change');
        await r.tool('submit_change', { summary: 'Free shipping from $50, with the total in cents' });
        r.say('Handed in again.');
      },
    },
  };

  let sessions = 0;
  const adapter = (provider: Provider): Adapter => {
    let cast = false;
    return {
      provider,
      check: async () => ({ provider, version: 'recorded', models: [{ id: 'Recorded', label: 'Recorded' }], problem: null }),
      limits: async () => ({ source: 'The demo', at: Date.now(), limits: [], problem: 'Recorded agents have no plan limits.' }),
      // Not a numbered title, so that each agent keeps the first words of its task.
      ask: async () => 'Recorded demo',
      open: async (o) => {
        const story = cast ? undefined : stories[provider];
        cast = true;
        o.onEvent({ type: 'session', id: `recorded-${++sessions}` });
        let turn: AbortController | undefined, worked = false, fixed = false;
        const over = (handedIn: boolean) => {
          gone[provider] ||= !handedIn;
          if (provider === 'claude') claudeOver.resolve();
        };
        const play = async (r: Recording, text: string) => {
          if (story && !worked) {
            worked = true;
            let done = false;
            try { await story.work(r); done = true; } finally { over(done); }
          } else if (story?.fix && !fixed && BLOCKED.test(text)) {
            fixed = true;
            await story.fix(r);
          } else if (!story || !text.includes('Code you may rely on changed:')) {
            r.say(PLAIN);
            // Said as a blocker where Orvyn would otherwise remind it to hand something in.
            if (!story || text.includes('You ended your turn, but did not')) await r.call('report_blocker', { reason: PLAIN }).catch(() => {});
          }
        };
        return {
          send: async (text) => {
            const abort = turn = new AbortController();
            void play(recording(o, abort.signal, pace), text).then(
              () => o.onEvent({ type: 'turn_ended', outcome: 'completed' }),
              (e) => { if (!abort.signal.aborted) o.onEvent({ type: 'turn_ended', outcome: 'failed', error: e.message }); },
            );
          },
          interrupt: async () => { turn?.abort(); o.onEvent({ type: 'turn_ended', outcome: 'interrupted' }); },
          close: () => { turn?.abort(); if (story && !worked) over(false); },
        };
      },
    };
  };
  return { claude: adapter('claude'), codex: adapter('codex') };
}
