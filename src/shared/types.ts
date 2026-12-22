import type { Plan } from './plan.ts';

export type Provider = 'claude' | 'codex';

export type Status = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'canceled' | 'disconnected' | 'blocked';

export type Usage = { input: number; cached: number; output: number };

/** A job description. Every edit makes a new version; an agent keeps the one it started with. */
export type Role = {
  id: string;
  version: number;
  name: string;
  instructions: string;
  /** Null means either one. */
  provider: Provider | null;
  /** Empty means the provider's default. */
  model: string;
  access: 'read' | 'write';
  /** Which of Orvyn's own tools it may call. */
  tools: string[];
};

export type Agent = {
  id: string;
  name: string;
  /** The role's name in the version this agent started with. */
  role: string;
  roleId: string;
  roleVersion: number;
  access: Role['access'];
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
  /** The queue only takes a change whose review is `none` or `approved`. `stuck` waits for the user, and `detail` says why. */
  review: 'none' | 'pending' | 'approved' | 'changes_requested' | 'stuck';
  /** What is happening to it now, and since when. */
  detail: string;
  at: number;
  /** What it is predicted to affect, in a few words. Empty while unknown or if nothing is. */
  impact: string;
};

export type Finding = { file: string; line: number; problem: string; /** The real line it points at. */ code: string };

export type Review = {
  change: number;
  reviewer: string | null;
  verdict: 'open' | 'approved' | 'changes_requested' | 'skipped';
  summary: string;
  findings: Finding[];
};

export type CheckResult = { command: string; code: number | null; output: string; ms: number };

/** What the queue found when it tested a change on top of the landed code. */
export type Validation = {
  target: string;
  merged: string | null;
  conflicts: string[];
  /** The combined result, and on failure each side by itself, to show who broke what. */
  together: CheckResult | null;
  alone: CheckResult | null;
  before: CheckResult | null;
  /** Landed code that likely explains a failure, from the code graph. */
  cause?: string;
  /** When the evidence was sent to the agent. */
  sentAt: number | null;
};

/** Where approved work lands. `behind` counts commits on the user's branch that are not in it. */
export type Target = { commit: string; landed: boolean; behind: number };

export type Project = { path: string; name: string; setupCommand: string; checkCommand: string };

export type ProviderInfo = {
  provider: Provider;
  version: string;
  models: { id: string; label: string }[];
  /** What is wrong and how to fix it. Null when ready. */
  problem: string | null;
};

/** One plan limit. Null means the provider did not say. Times are in milliseconds. */
export type Limit = { name: string; used: number | null; resetsAt: number | null };
/** Plan limits as the provider gave them at `at`. `problem` says why there are none. */
export type Limits = { source: string; at: number; limits: Limit[]; problem: string | null };
/** What an agent has used, and when its provider last reported it. */
export type AgentUsage = Pick<Agent, 'id' | 'name' | 'provider' | 'model' | 'usage'> & { at: number | null };

export type LogEvent = { id: number; agentId: string; type: 'status' | 'user' | 'text' | 'tool' | 'usage' | 'approval' | 'change' | 'message' | 'review'; at: number; data: Record<string, any> };

/** Something that really happened between two agents, read from the event log. */
export type Link = { from: string; to: string; kind: 'message' | 'review' };

export type State = { project: Project | null; dirty: boolean; agents: Agent[]; approvals: Approval[]; changes: Change[]; links: Link[]; plans: Plan[]; target: Target | null; lastEvent: number };

/** What the live stream carries. `delta` is unsaved partial text; the finished text follows as a saved event. */
export type LiveMessage =
  | { kind: 'event'; event: LogEvent; agent: Agent; approval?: Approval; change?: Change }
  | { kind: 'plans'; plans: Plan[] }
  | { kind: 'change'; change: Change }
  | { kind: 'delta'; agentId: string; text: string };
