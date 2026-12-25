import type { Provider } from './types.ts';

/** An agent that a conversation started for part of its work. */
export type Subagent = { id: string; title: string; updated: number; active: boolean };

/** One piece of work in a session: a step of the list it keeps, or what it handed to a subagent. `stopped` was begun and not finished. */
export type SessionTask = {
  title: string;
  state: 'waiting' | 'working' | 'done' | 'stopped';
  /** The subagent that has it, with an id if its conversation can be read. The main agent has the others. */
  by?: { id?: string; name: string };
};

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
  /** The Codex thread that started this one, and what that one calls it. */
  parent?: string;
  nickname?: string;
  /** Those at work now or in the last hour, oldest first. */
  subagents?: Subagent[];
  /** As far as the provider saved them. */
  tasks?: SessionTask[];
};
export type SessionLine = { kind: 'user' | 'assistant' | 'tool'; text: string };
export type SessionList = { sessions: SavedSession[]; more: boolean };
export type Transcript = { subagents?: { id: string; title: string }[]; lines: SessionLine[]; truncated: boolean };
