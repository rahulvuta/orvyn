import { z } from 'zod';
import type { Agent } from '../shared/types.ts';
import type { Engine } from './engine.ts';
import { tool, type Tool } from './mcp.ts';
import { contains, diff, hasMore, target } from './worktrees.ts';

/** Handing in work, and what happens to an agent that stops without doing so. */
export class Duties {
  private engine: Engine;
  private blockers = new Map<string, string>();
  private reminded = new Set<string>();
  private tasked: (id: string) => boolean;

  /** `owed` names what else an agent still has to do. `waitingFor` says what has to happen before it can go on.
   *  `tasked` agents owe a plan a result, and `delegated` ones may have left all the work to their team. */
  constructor(o: { engine: Engine; allowed(a: Agent): string[]; owed(a: Agent): string | undefined; waitingFor(id: string): string | undefined; tasked(id: string): boolean; delegated(id: string): boolean }) {
    const { engine } = o;
    this.engine = engine; this.tasked = o.tasked;
    engine.subscribe((m) => {
      if (m.kind !== 'event') return;
      const { agent: { id, status }, event: { type, data } } = m;
      if (type === 'user' && !data.fromId) this.reminded.delete(id); // new work, from you or from Orvyn
      if (type === 'change' && data.state === 'submitted') {
        this.blockers.delete(id); this.reminded.delete(id);
        if (status === 'blocked') setImmediate(() => { if (engine.agent(id).status === 'blocked') engine.mark(id, 'completed', 'Submitted its work'); });
      }
      if (type === 'status' && data.to === 'running' && data.from) this.blockers.delete(id);
      // Later, so the engine finishes ending the turn first.
      if (type === 'status' && data.to === 'completed' && data.from === 'running') setImmediate(() => this.ended(id, o).catch((e) => console.error(e)));
    });
  }

  tools: Record<string, Tool> = {
    submit_change: tool({
      description: 'Hand in your finished work. Orvyn commits it, has it reviewed and tests it with the landed code. Call it when the task is done, and again after you fix a change that was blocked or sent back, also if the landed code turned out to need nothing from you. Work you do not submit cannot land.',
      input: { summary: z.string().min(1).max(200).describe('One line: what the change does') },
      writes: true,
      run: async (agent, { summary }) => {
        const over = await this.nothingLeft(agent);
        if (over) return over;
        const c = await this.engine.submitChange(agent.id, summary);
        return `Submitted as #${c.id}. ${c.review === 'pending' ? 'Another agent reviews it now.' : 'It is in the merge line.'} End your turn; you will hear if something needs fixing.`;
      },
    }),
    report_blocker: tool({
      description: 'Say that you cannot finish, and what you need. The user sees it when your turn ends.',
      input: { reason: z.string().min(1).max(1000) },
      run: (agent, { reason }) => {
        this.blockers.set(agent.id, reason);
        return 'Reported. End your turn now.';
      },
    }),
  };

  /**
   * Closes a blocked change if its agent, after looking again, has exactly the landed code. Says so, or nothing if there is something to hand in.
   * An agent that landed nothing since it was asked may just have given up, so that stays blocked and the user sees it.
   */
  private async nothingLeft(a: Agent) {
    const last = this.engine.lastChange(a.id);
    if (last?.state !== 'blocked' || !a.worktree || this.tasked(a.id) || !this.engine.delivered(a.id) || await diff(a.worktree, a.base) !== '') return;
    const repo = this.engine.project()!.path, { commit } = await target(repo);
    if (await diff(a.worktree, commit) !== '') {
      if (await contains(repo, a.base, commit)) return;
      this.engine.tell(a.id, `The newest landed code is now in your worktree. Check whether it does what your blocked change #${last.id} "${last.summary}" was for. If something is missing, add it. Then call submit_change, also if nothing needs to change.`, commit);
      return 'Nothing of yours is left to land, but newer code has landed. You get it when this turn ends. End your turn now.';
    }
    if (this.engine.change(last.id).state !== 'blocked') return; // the user was faster
    this.engine.setChange(last.id, { state: 'replaced' }, 'Closed by Orvyn: the landed code already has it');
    this.blockers.delete(a.id);
    return `Closed #${last.id}: your files are the same as the landed code, so nothing is left to land. End your turn.`;
  }

  private async ended(id: string, o: { allowed(a: Agent): string[]; owed(a: Agent): string | undefined; waitingFor(id: string): string | undefined; tasked(id: string): boolean; delegated(id: string): boolean }) {
    const a = this.engine.agent(id);
    if (a.status !== 'completed') return; // more messages were waiting
    const reason = this.blockers.get(id);
    if (reason) return this.engine.mark(id, 'blocked', reason);
    const other = o.waitingFor(id);
    if (other) return this.engine.mark(id, 'waiting', other);
    const owed = o.owed(a) ?? (o.allowed(a).includes('submit_change') && await this.unsubmitted(a, o.tasked(id), o.delegated(id)) ? 'call submit_change' : undefined);
    if (!owed || this.engine.agent(id).status !== 'completed') return;
    if (this.reminded.has(id)) return this.engine.mark(id, 'blocked', `Finished twice, but did not ${owed}`);
    this.engine.tell(id, `You ended your turn, but did not ${owed}. Do it now if the work is ready. If you cannot finish or nothing needs to change, call report_blocker and say why.`);
    this.reminded.add(id);
  }

  private async unsubmitted(a: Agent, tasked: boolean, delegated: boolean) {
    const last = this.engine.lastChange(a.id);
    if (!last && delegated) return await this.engine.changes(a.id) !== '';
    if (last && tasked && ['landed', 'canceled'].includes(last.state)) return true; // that was an earlier task
    if (!last || last.state === 'blocked' || (last.state === 'submitted' && last.review === 'changes_requested')) return true;
    return !!a.worktree && await hasMore(a.worktree, last.head, a.base);
  }
}
