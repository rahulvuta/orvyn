import type { Provider } from './types.ts';

/** One thing connecting does. Nothing is done that was not shown like this first. */
export type ConnectStep = {
  id: 'folder' | 'claude-md' | 'agents-md' | Provider;
  title: string;
  /** Where it writes, or that it runs a command. */
  where: string;
  /** Exactly what is added or run. */
  text: string;
  /** Already in place, so there is nothing to do. */
  done: boolean;
  /** Why it cannot be done. */
  problem: string;
};

/** Whether the user's own sessions in this project may ask the graph. */
export type Guests = { connected: boolean; calls: number; usedAt: number | null; steps: ConnectStep[]; /** Names exactly these steps. */ seen: string; /** What is wrong in `.orvyn/`. */ problems: string[] };
