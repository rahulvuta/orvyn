import type { Provider } from './types.ts';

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
};
export type SessionLine = { kind: 'user' | 'assistant' | 'tool'; text: string };
export type SessionList = { sessions: SavedSession[]; more: boolean };
export type Transcript = { subagents?: string[]; lines: SessionLine[]; truncated: boolean };
