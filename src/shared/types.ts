import type { Assumption, Overlap, Preview } from './impact.ts';
import type { Plan } from './plan.ts';

export type Provider = 'claude' | 'codex';
export const NAMES: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex' };

/** "When a task mentions one of these words, use this model." The words are separated by commas. */
export type ModelRule = { words: string; provider: Provider; model: string };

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
  /** Empty means the provider's default, `auto` that Orvyn chooses for each task. */
  model: string;
  access: 'read' | 'write';
  /** Which of Orvyn's own tools it may call. */
  tools: string[];
  /** Ids of the outside tool servers it was granted. A removed one stays listed and does nothing. */
  servers: string[];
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
  /** Why Auto took this model. Empty when Auto was not asked. */
  chosen: string;
  task: string;
  /** The task in a few words. */
  title: string;
  status: Status;
  /** Why it has this status, or what it is doing right now. */
  activity: string;
  branch: string;
  base: string;
  worktree: string | null;
  /** Null until the provider reports usage. */
  usage: Usage | null;
  /** How many tokens it may use before it waits for you, counted by `spent`. Null means no limit. */
  budget: number | null;
  x: number;
  y: number;
};

/** Orvyn paused it, not the user, and only the user can let it go on. */
export const pausedByOrvyn = (a: Agent) => a.status === 'waiting' && /^(Interrupted after|Reached its budget)/.test(a.activity);

export type Approval = {
  id: string;
  agentId: string;
  kind: 'command' | 'files' | 'tool' | 'outside' | 'network';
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
  /** These results are of the tests that the change affects. They failed, so the whole check did not run. */
  early?: boolean;
  /** Landed code that likely explains a failure, from the code graph. */
  cause?: string;
  /** The check passed, but this change and what landed since it was started may not fit, as the agent is told here. */
  clash?: string;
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

export type LogEvent = { id: number; agentId: string; type: 'status' | 'user' | 'text' | 'tool' | 'usage' | 'approval' | 'change' | 'message' | 'review' | 'task'; at: number; data: Record<string, any> };

/** What the activity log can be narrowed to, and the events each covers. */
export const ACTIVITY_TYPES = {
  approval: { label: 'Approvals', types: ['approval'] },
  change: { label: 'Changes', types: ['change'] },
  review: { label: 'Reviews', types: ['review'] },
  message: { label: 'Messages', types: ['user', 'message'] },
  text: { label: 'Replies', types: ['text'] },
  tool: { label: 'Commands and tools', types: ['tool'] },
  status: { label: 'Status', types: ['status'] },
  task: { label: 'Tasks given', types: ['task'] },
} satisfies Record<string, { label: string; types: LogEvent['type'][] }>;

/** One page of the activity log. `tasks` comes with the first page only; its ids are those of the events that started them. */
export type ActivityPage = { events: LogEvent[]; more: boolean; tasks: { id: number; agentId: string; title: string }[] };

export type PullRequest = { number: number; title: string; branch: string; /** It comes from the branch you are on. */ mine: boolean; draft: boolean; checks: { name: string; result: 'passed' | 'failed' | 'pending' }[] };

/** What GitHub said at one moment, or why it could not be asked. The counts are null when both sides have commits the other lacks and nobody can count them. */
export type GitHub = { problem: string } | {
  problem: null; repo: string; at: number; pulls: PullRequest[]; more: boolean;
  branch: { name: string; remote: string; published: boolean; ahead: number | null; behind: number | null } | null;
};

/** Something that really happened between two agents, read from the event log. */
export type Link = { from: string; to: string; kind: 'message' | 'review' };

export type State = { project: Project | null; dirty: boolean; agents: Agent[]; approvals: Approval[]; changes: Change[]; links: Link[]; plans: Plan[]; overlaps: Overlap[]; previews: Preview[]; assumptions: Assumption[]; target: Target | null; lastEvent: number; /** Set when the agents are recordings. */ demo?: boolean };

/** What the live stream carries. `delta` is unsaved partial text; the finished text follows as a saved event. */
export type LiveMessage =
  | { kind: 'event'; event: LogEvent; agent: Agent; approval?: Approval; change?: Change }
  | { kind: 'plans'; plans: Plan[] }
  | { kind: 'overlaps'; overlaps: Overlap[] }
  | { kind: 'previews'; previews: Preview[] }
  | { kind: 'assumptions'; assumptions: Assumption[] }
  | { kind: 'change'; change: Change }
  | { kind: 'agent'; agent: Agent }
  | { kind: 'delta'; agentId: string; text: string };
