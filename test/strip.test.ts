import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Agent, Change, State } from '../src/shared/types.ts';
import { strip } from '../src/web/strip.ts';

const agent = (usage: Agent['usage']) => ({ usage }) as Agent;
const change = (id: number, state: Change['state']) => ({ id, state }) as Change;
const state = (agents: Agent[], changes: Change[] = []): Pick<State, 'agents' | 'changes'> => ({ agents, changes });

test('the strip counts what landed, is blocked, needs the user and was used', () => {
  assert.equal(strip(state([]), 0), null, 'nothing to show without agents');
  assert.deepEqual(strip(state([agent(null)]), 0), { landed: 0, landedChange: undefined, blocked: 0, blockedChange: undefined, needs: 0, tokens: 0 }, 'an agent that reported nothing adds nothing');
  assert.deepEqual(
    strip(state([agent({ input: 1000, cached: 900, output: 50 }), agent(null), agent({ input: 10, cached: 0, output: 1 })], [change(1, 'landed'), change(2, 'blocked'), change(3, 'landed'), change(4, 'awaiting'), change(5, 'canceled')]), 3),
    { landed: 2, landedChange: 3, blocked: 1, blockedChange: 2, needs: 3, tokens: 1061 }, 'cached tokens are part of input');
});
