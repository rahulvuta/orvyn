import type { Usage } from './types.ts';
export type RecordKind = 'session' | 'commit' | 'request' | 'tool' | 'mcp' | 'review' | 'plan' | 'task' | 'turn';
export type PastAction = { kind: RecordKind; text: string; state?: string; at?: number };
export type Summary = {
  id: string;
  actions: PastAction[];
  usage?: Usage;
  partial: boolean;
  unavailable?: boolean;
  /** How its last turn ended. `open` when it was cut off, or is still going. */
  last?: 'done' | 'failed' | 'open';
  /** What a long conversation was about before it was cut down to a summary. */
  recap?: string;
  /** Files it wrote, relative to its folder, and the short hashes of commits it made. */
  files?: string[];
  commits?: string[];
};
export type Commit = { hash: string; at: number; author: string; subject: string; files: number; added: number; removed: number };

/** Which column of the task board a saved conversation belongs in, given how many of its steps are unchecked. */
export function sessionLane(active: boolean, updated: number, last: Summary['last'], left: number) {
  // Claude does not always say that a chat is live. A turn that is still open and was written to minutes ago is.
  if (active || (last === 'open' && Date.now() - updated < 5 * 60_000)) return 'running';
  if (last === 'failed') return 'blocked';
  // A turn that ended normally is finished: a step it left unchecked is more likely a stale list than work to do.
  if (last === 'done') return 'done';
  return left || last === 'open' ? 'planned' : 'done';
}
