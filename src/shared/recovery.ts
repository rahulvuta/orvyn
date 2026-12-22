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
