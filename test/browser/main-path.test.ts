import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '../..');
const TEST_NAME = 'a \\$20 cart pays for shipping';

const until = async <T>(what: string, ok: () => T | Promise<T>): Promise<NonNullable<T>> => {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const found = await ok();
    if (found) return found;
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** An installed Chrome or Chromium: the runners of GitHub have one, so none is downloaded. */
function findChrome() {
  const names = ['google-chrome', 'chromium', 'chromium-browser'];
  const paths = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : [
    ...(process.env.PATH ?? '').split(':').flatMap((dir) => names.map((name) => join(dir, name))),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  const found = paths.find((p) => existsSync(p));
  assert.ok(found, 'No browser was found. Install Google Chrome or Chromium, or set CHROME_PATH to its program.');
  return found;
}

/** A headless browser with a profile of its own, driven over the DevTools protocol: just enough of it to read a page and click. */
async function openPage(program: string, profile: string, env: NodeJS.ProcessEnv, started: (child: ChildProcess) => void) {
  // No keychain and no password store, so that nothing of yours is asked for.
  const chrome = spawn(program, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1400,900', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', 'about:blank'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  started(chrome);
  let log = '';
  chrome.on('error', (e) => { log += e.message; });
  chrome.stderr!.setEncoding('utf8').on('data', (d) => { log += d; });
  const address = await until('the browser to start', () => {
    assert.equal(chrome.exitCode, null, `the browser ended at once: ${log}`);
    return log.match(/DevTools listening on (ws:\S+)/)?.[1];
  });
  const socket = new WebSocket(address);
  await once(socket, 'open');

  let sent = 0, session: string | undefined;
  const waiting = new Map<number, PromiseWithResolvers<any>>();
  const errors: string[] = [];
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data as string);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    const answer = waiting.get(m.id);
    if (!answer) return;
    waiting.delete(m.id);
    if (m.error) answer.reject(new Error(m.error.message));
    else answer.resolve(m.result);
  });
  socket.addEventListener('close', () => { for (const answer of waiting.values()) answer.reject(new Error(`the browser is gone: ${log}`)); });
  const send = (method: string, params: object = {}) => {
    const answer = Promise.withResolvers<any>();
    // A closed socket drops what is sent, and no answer would ever come.
    if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`the browser is gone: ${log}`));
    waiting.set(++sent, answer);
    socket.send(JSON.stringify({ id: sent, method, params, sessionId: session }));
    return answer.promise;
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Runtime.enable');

  const run = async (expression: string) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true });
    assert.equal(r.exceptionDetails, undefined, r.exceptionDetails?.exception?.description);
    return r.result.value;
  };
  const text = (): Promise<string> => run('document.body.innerText');
  /** Waits until the page says `what`, and fails as soon as the page throws. */
  const wait = <T>(what: string, ok: () => Promise<T>) => until(what, () => {
    assert.deepEqual(errors, [], 'the page threw');
    return ok();
  });
  const see = (what: RegExp, where = 'body') => wait(`to read ${what}`, async () =>
    what.test(await run(`[...document.querySelectorAll('${where}')].map((e) => e.innerText).join('\\n')`)));
  /** Where a button that reads like this is, once a person could click it: in view and with nothing over it. */
  const button = (name: RegExp) => wait(`a button that reads ${name}`, () => run(`(() => {
    for (const e of document.querySelectorAll('button, [role=button], [role=tab]')) {
      if (e.disabled || !${name}.test(e.innerText)) continue;
      e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (r.width && e.contains(document.elementFromPoint(x, y))) return { x, y };
    }
  })()`) as Promise<{ x: number; y: number } | undefined>);
  const click = async (name: RegExp) => {
    const at = await button(name);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const open = (url: string) => send('Page.navigate', { url });
  /** Asks the browser to quit, which also ends the processes it started. */
  const close = () => { session = undefined; return send('Browser.close').catch(() => {}); };
  return { open, text, see, button, click, close, errors };
}

/** Ends a process and waits for it, by force if asking does not do it. */
async function end(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const gone = once(child, 'exit');
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 15_000);
  await gone;
  clearTimeout(force);
}

test('a person follows the demo in a browser, from the break on the canvas to the fix landed', { timeout: 300_000 }, async (t) => {
  const program = findChrome();
  // Everything the demo and the browser write goes below this one folder. Short, since the browser makes a socket in it.
  const base = mkdtempSync(join(tmpdir(), 'ob-'));
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: base, ORVYN_NO_OPEN: '1', ORVYN_DEMO_PACE: '0.5' };
  // It would make the shop's tests report to this run.
  delete env.NODE_TEST_CONTEXT;
  const children: ChildProcess[] = [];
  let page: Awaited<ReturnType<typeof openPage>> | undefined;
  let cleaning: Promise<void> | undefined;
  /** Once, whether the test passed, failed or was stopped. */
  const clean = () => cleaning ??= (async () => {
    await page?.close();
    for (const child of children.toReversed()) await end(child);
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  })();
  t.after(clean);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void clean().finally(() => process.exit(1)));

  const demo = spawn(process.execPath, [join(ROOT, 'demo/main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(demo);
  let out = '';
  for (const s of [demo.stdout!, demo.stderr!]) s.setEncoding('utf8').on('data', (d) => { out += d; });

  try {
    const link = await until('the demo link', () => {
      assert.equal(demo.exitCode, null, out);
      return out.match(/http:\/\/127\.0\.0\.1:\d+\/\?key=[0-9a-f]+/)?.[0];
    });
    page = await openPage(program, join(base, 'profile'), env, (child) => children.push(child));
    const { see, button, click } = page;
    await page.open(link);

    await see(/Demo: the two agents are recorded\. The merging and testing are real\./);
    await button(new RegExp(`Together, this test fails\\s+${TEST_NAME}`));
    await click(/Integration queue/);
    await see(/When an Orvyn agent hands in work, it is tested here/);

    // Opened again, it shows the change that waits for you and not the newer one behind it.
    await button(/Ready to land\s+Make cartTotal\(\) return whole cents/);
    await button(/In line\s+Add shipping, free from \$50/);
    await click(/^\s*Canvas\s*$/);
    await click(/Integration queue/);
    await click(/^\s*Land it\s*$/);
    await click(/Blocked\s+Add shipping, free from \$50/);
    await see(/Why it is blocked/);
    await see(/return cartTotal\(lines\) >= 50 \? 0 : 5;/, '.diff-body');
    await see(new RegExp(`Both together\\s+Failed[^]*${TEST_NAME}`), 'aside');

    await click(/Ready to land\s+Free shipping from \$50/);
    await see(/Both together\s+Passed/, 'aside');
    await see(/return cartTotal\(lines\) >= 5000 \? 0 : 5;/, '.diff-body');
    await click(/^\s*Land it\s*$/);
    await button(/Landed\s+Free shipping from \$50/);
    await see(/orvyn\/integration\s+2 landed/);
    assert.deepEqual(page.errors, [], 'the page threw');
  } catch (e) {
    console.error(`--- What the page showed ---\n${await page?.text().catch((why) => why.message)}\n--- What the demo said ---\n${out}`);
    throw e;
  }

  await clean();
  assert.equal(existsSync(base), false);
  // A browser's helpers end a moment after it does. One that stays is a leak.
  const left = () => execFileSync('ps', ['-A', '-ww', '-o', 'command=']).toString().split('\n').filter((command) => command.includes(base));
  for (const by = Date.now() + 20_000; left().length && Date.now() < by;) await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(left(), [], 'a process of the demo or the browser is left');
});
