import type { Approval, Provider, ProviderInfo, Usage } from '../../shared/types.ts';

export type AgentEvent =
  | { type: 'session'; id: string }
  | { type: 'delta'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; summary: string; state: 'started' | 'ok' | 'failed'; output?: string }
  | { type: 'usage'; usage: Usage } // this turn only; input includes cached
  | { type: 'turn_ended'; outcome: 'completed' | 'interrupted' | 'failed'; error?: string }
  | { type: 'closed'; reason: string };

export type Ask = Pick<Approval, 'kind' | 'action' | 'cwd' | 'reason'>;

export type OpenOptions = {
  cwd: string;
  model: string;
  resumeId?: string;
  onEvent(e: AgentEvent): void;
  onApproval(a: Ask): Promise<{ allow: boolean; note?: string }>;
};

export interface Session {
  send(text: string): Promise<void>;
  interrupt(): Promise<void>;
  close(): void;
}

export interface Adapter {
  provider: Provider;
  check(): Promise<ProviderInfo>;
  open(o: OpenOptions): Promise<Session>;
}

export const INSTRUCTIONS = `You are working in your own Git worktree inside Orvyn, a tool that coordinates several coding agents on one repository.
- Edit files only inside your working directory.
- Do not run Git commands that write (commit, checkout, merge, rebase, push, stash). Orvyn records your changes.
- If CLAUDE.md or AGENTS.md exists at the root of your working directory, read it before you change code.
- If a command is declined, do not try to get the same effect another way. Say what you needed and stop.
- When you finish, say briefly what you changed and what you could not check.`;
