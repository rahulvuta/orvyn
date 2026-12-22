import type { Usage } from './types.ts';
export type RecordKind = 'session' | 'commit' | 'request' | 'tool' | 'mcp' | 'review' | 'plan' | 'task' | 'turn';
export type PastAction = { kind: RecordKind; text: string; state?: string; at?: number };
export type Summary = { id: string; actions: PastAction[]; usage?: Usage; partial: boolean; unavailable?: boolean };
export type Commit = { hash: string; at: number; author: string; subject: string };
