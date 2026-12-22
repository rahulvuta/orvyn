import { createHash } from 'node:crypto';

/**
 * How often the same thing may come out the same way, since the last edit and with nothing new in between.
 * A failing command: a flaky one deserves a retry or two, a fourth identical failure tells nobody anything.
 * A read of the same lines: long conversations lose them, so an agent may look again a few times.
 * Everything else that works, and anything next to a `sleep`: this is how one waits for a server or a build.
 */
const FAILING = 4, READING = 6, WAITING = 20;

const EDIT = /^(Edit|MultiEdit|Write|NotebookEdit) /;
const READ = /^(Read |\$ (\S*sh -l?c ['"]?)?(cat|nl|head|bat|sed -n) )/;
// One of Orvyn's or an outside server's tools. What it was called with is not known, so the same answer may be to another question.
const TOOL = /^[\w-]+: /;

/** Leaves out what differs between two runs that went the same way. Other numbers stay: fewer failing tests is progress. */
const plain = (output: string) => output
  .replace(/\x1b\[[\d;?]*[A-Za-z]/g, '')
  .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?([.,]\d+)?Z?|\b\d\d?:\d\d:\d\d([.,]\d+)?\b/g, '<time>')
  .replace(/duration_ms:? [\d.]+|\b\d[\d.,]*\s?(ms|µs|s|secs?|seconds?|m|mins?|minutes?)\b/g, '<time>')
  .replace(/\b0x[\da-f]+\b|\b[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}\b|\bpid:? \d+|\(node:\d+\)/gi, '<id>')
  .replace(/(\/private)?(\/tmp|\/var\/folders)\/[^\s:'")]+/g, '<temp>')
  .replace(/\s+/g, ' ').trim();

/** Watches the tools of one turn for an agent that goes in circles. Longer circles count too, as long as nothing in them is new. */
// shortcut: something new each time between the same failures counts as looking into it, the limit of steps in a turn ends that.
export class Loop {
  /** How often each outcome was seen since the last edit, and since anything new. */
  private seen = new Map<string, number>();
  private again = new Map<string, number>();
  private waits = false;

  /** Takes a tool that ended. Says what is being repeated, once it is too often. */
  add(summary: string, failed: boolean, output = ''): { what: string; times: number } | undefined {
    if (!failed && EDIT.test(summary)) { this.seen.clear(); this.again.clear(); this.waits = false; return; }
    const key = createHash('sha1').update(`${failed}\n${summary}\n${plain(output)}`).digest('hex');
    const times = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, times);
    if (times === 1) { this.again.clear(); this.waits = false; }
    if (/\bsleep\b/.test(summary)) this.waits = true;
    if (times === 1) return;
    const row = (this.again.get(key) ?? 0) + 1;
    this.again.set(key, row);
    const most = this.waits || TOOL.test(summary) ? WAITING : failed ? FAILING : READ.test(summary) ? READING : WAITING;
    if (row + 1 >= most) return { what: summary.replace(/^\$ /, '').split('\n')[0].slice(0, 60), times };
  }
}
