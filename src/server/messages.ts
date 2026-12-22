import { z } from 'zod';
import type { Agent } from '../shared/types.ts';
import { UserError, type Engine } from './engine.ts';
import { tool, type Tool } from './mcp.ts';

/** How long a request may go unanswered before its sender is told. */
const PATIENCE = 10 * 60_000;

/** Messages between agents. The engine stores and delivers them; this decides who may send what to whom. */
export class Messages {
  private engine: Engine;
  private patience: number;
  /** Requests without an answer yet. Not kept over a restart, which wakes nobody. */
  private open = new Map<number, { from: string; to: string; timer: NodeJS.Timeout }>();
  /** The list of agents each one last read. */
  private told = new Map<string, string>();

  constructor(engine: Engine, patience = PATIENCE) { this.engine = engine; this.patience = patience; }

  tools: Record<string, Tool> = {
    send_message: tool({
      description: 'Tell another agent something it needs, such as an interface you changed. It reads the message between its turns. If you need an answer, use the kind "request" and end your turn: the answer starts your next one. Do not send thanks or confirmations.',
      input: {
        to: z.string().describe('The name of the agent, such as "Codex 1"'),
        body: z.string().min(1).max(8000),
        kind: z.enum(['note', 'request', 'response', 'contract']).default('note').describe('"contract" describes an interface others rely on'),
        reply_to: z.number().int().optional().describe('The number of the message you are answering'),
      },
      run: (from, a) => {
        const others = this.others(from);
        const to = others.find((x) => x.name.toLowerCase() === a.to.trim().toLowerCase());
        if (!to) throw new UserError(`There is no other agent called ${a.to}. ${others.length ? `You can write to:\n${this.roster(others)}` : 'You are the only one.'}`);
        const id = this.engine.relay(from.id, to.id, a.body, a.kind, a.reply_to);
        for (const [n, r] of this.open) if (r.from === to.id && r.to === from.id) this.close(n);
        if (a.kind === 'request') this.open.set(id, { from: from.id, to: to.id, timer: setTimeout(() => this.expire(id), this.patience).unref() });
        const soon = this.engine.working(to.id) || this.engine.agent(to.id).status === 'queued'; // busy also while it waits for an approval
        return `Message ${id} is on its way. ${soon ? `${to.name} reads it when its next turn starts.` : `${to.name} is not working now and reads it when the user continues it.`}`;
      },
    }),
  };

  /** Whose answer this agent is still waiting for, if anyone's. */
  waitingFor(agentId: string) {
    const r = [...this.open.values()].find((x) => x.from === agentId);
    return r && `Waiting for an answer from ${this.engine.agent(r.to).name}`;
  }

  /** The other agents, once and again whenever the list changes. */
  brief(a: Agent) {
    const now = this.roster(this.others(a));
    if (now === (this.told.get(a.id) ?? '')) return '';
    this.told.set(a.id, now);
    return now ? `Other agents on this repository:\n${now}\n\nTheir work is not in your files until it lands. Build on the code you have, not on what they plan. Orvyn tells you when code you use changes.` : '';
  }

  private others(a: Agent) { return this.engine.agents().filter((x) => x.id !== a.id && x.status !== 'canceled'); }

  private roster(list: Agent[]) { return list.map((x) => `- ${x.name} (${x.role}): ${x.task.split('\n')[0].slice(0, 100)}`).join('\n'); }

  private close(id: number) { clearTimeout(this.open.get(id)?.timer); this.open.delete(id); }

  private expire(id: number) {
    const r = this.open.get(id)!;
    this.close(id);
    // An agent the user paused or that lost its connection stays that way.
    if (this.engine.working(r.from) || this.engine.expects(r.from)) this.engine.tell(r.from, `${this.engine.agent(r.to).name} has not answered your message ${id}. Continue without the answer if you can. If you cannot, report a blocker.`);
  }
}
