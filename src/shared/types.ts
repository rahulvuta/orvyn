export type Provider = 'claude' | 'codex';

export type Status = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'canceled' | 'disconnected';

export type Usage = { input: number; cached: number; output: number };

export type Agent = {
  id: string;
  name: string;
  provider: Provider;
  model: string;
  task: string;
  status: Status;
  /** Why it has this status, or what it is doing right now. */
  activity: string;
  branch: string;
  base: string;
  worktree: string | null;
  /** Null until the provider reports usage. */
  usage: Usage | null;
  x: number;
  y: number;
};

export type Approval = {
  id: string;
  agentId: string;
  kind: 'command' | 'files' | 'tool';
  /** The exact action. Shown to the user and never edited after it is asked. */
  action: string;
  cwd: string;
  reason: string;
  state: 'pending' | 'allowed' | 'declined' | 'expired';
};

/** Committed work an agent handed in. The merge queue owns `state`; review owns `review`. */
export type Change = {
  id: number;
  agentId: string;
  summary: string;
  base: string;
  head: string;
  state: 'submitted' | 'validating' | 'awaiting' | 'blocked' | 'landed' | 'canceled' | 'replaced';
  /** The queue only takes a change whose review is `none` or `approved`. */
  review: 'none' | 'pending' | 'approved' | 'changes_requested';
};

export type Project = { path: string; name: string; setupCommand: string };

export type ProviderInfo = {
  provider: Provider;
  version: string;
  models: { id: string; label: string }[];
  /** What is wrong and how to fix it. Null when ready. */
  problem: string | null;
};

export type LogEvent = { id: number; agentId: string; type: 'status' | 'user' | 'text' | 'tool' | 'usage' | 'approval' | 'change'; at: number; data: Record<string, any> };

export type State = { project: Project | null; dirty: boolean; agents: Agent[]; approvals: Approval[]; changes: Change[]; lastEvent: number };

/** What the live stream carries. `delta` is unsaved partial text; the finished text follows as a saved event. */
export type LiveMessage =
  | { kind: 'event'; event: LogEvent; agent: Agent; approval?: Approval; change?: Change }
  | { kind: 'delta'; agentId: string; text: string };
