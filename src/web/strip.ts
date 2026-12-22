import type { State } from '../shared/types.ts';

/** What the strip on the canvas says. Zero is left out there. `change` is the newest one, to open. */
export type Strip = { landed: number; landedChange?: number; blocked: number; blockedChange?: number; needs: number; /** Read and written, by the agents whose provider reported. */ tokens: number };

/** The state of the project in four numbers. Null without agents, since there is nothing to sum up. */
export function strip({ agents, changes }: Pick<State, 'agents' | 'changes'>, needs: number): Strip | null {
  if (!agents.length) return null;
  const [landed, blocked] = (['landed', 'blocked'] as const).map((s) => changes.filter((c) => c.state === s));
  return {
    landed: landed.length, landedChange: landed.at(-1)?.id, blocked: blocked.length, blockedChange: blocked.at(-1)?.id, needs,
    tokens: agents.reduce((n, a) => n + (a.usage ? a.usage.input + a.usage.output : 0), 0),
  };
}
