import type { Provider } from './types.ts';

/** An agent that a Claude Code conversation started for part of its work. */
export type Subagent = { id: string; title: string; updated: number; active: boolean };

export type SavedSession = {
  id: string;
  provider: Provider;
  title: string;
  origin: string;
  cwd: string;
  branch?: string;
  model?: string;
  updated: number;
  active: boolean;
  /** A thread the provider started for its own checks. */
  helper?: boolean;
  /** Those at work now or in the last hour, oldest first. */
  subagents?: Subagent[];
};
export type SessionLine = { kind: 'user' | 'assistant' | 'tool'; text: string };
export type SessionList = { sessions: SavedSession[]; more: boolean };
export type Transcript = { subagents?: { id: string; title: string }[]; lines: SessionLine[]; truncated: boolean };
