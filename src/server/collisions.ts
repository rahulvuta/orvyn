import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { overlapText, type Overlap } from '../shared/impact.ts';
import type { Agent } from '../shared/types.ts';
import { asData } from './data.ts';
import type { Engine } from './engine.ts';
import type { Impacts } from './impacts.ts';
import type { Pair, Previews } from './previews.ts';
import { git, snapshot, target } from './worktrees.ts';

/** How long edits are gathered before they are compared. */
const WAIT_MS = 15_000;

/** An agent's worktree when it was last looked at. */
type Seen = { base: string; head: string; tree: string; edited: boolean };

/** Warns two agents and the user while both still work, if their unlanded edits meet. It decides nothing. */
export class Collisions {
  private engine: Engine;
  private db: DatabaseSync;
  private impacts: Impacts;
  private previews?: Previews;
  private wait: number;
  private timer: NodeJS.Timeout | null = null;
  /** Agents that used a tool since the last look. */
  private busy = new Set<string>();
  private seen = new Map<string, Seen>();
  private last = '';
  private landed = '';

  constructor(o: { engine: Engine; db: DatabaseSync; impacts: Impacts; /** Tests together the work of those that overlap. */ previews?: Previews; wait?: number }) {
    this.engine = o.engine; this.db = o.db; this.impacts = o.impacts; this.previews = o.previews; this.wait = o.wait ?? WAIT_MS;
    // A row stays after its overlap ends, so nobody is told twice, also after a restart.
    this.db.exec('CREATE TABLE IF NOT EXISTS overlaps (one TEXT NOT NULL REFERENCES agents(id), two TEXT NOT NULL REFERENCES agents(id), id TEXT NOT NULL, data TEXT NOT NULL, open INTEGER NOT NULL, PRIMARY KEY (one, two, id))');
    o.engine.overlaps = () => this.open();
    o.engine.aside = (a) => this.aside(a.id);
    o.engine.subscribe((m) => {
      if (m.kind !== 'event') return;
      const { agent, event: { type, data }, change } = m;
      if (type === 'tool' && data.state !== 'started' && agent.access === 'write') {
        this.busy.add(agent.id);
        this.soon();
      }
      if ((type === 'status' && agent.status === 'canceled') || (type === 'change' && change && ['landed', 'canceled'].includes(change.state))) this.end(agent.id);
    });
    // Another check command may give a verdict where there was none.
    const before = o.engine.onProject;
    o.engine.onProject = () => { before(); this.last = ''; this.soon(); };
  }

  /** Free again only when the look begins, so at most one waits its turn. */
  private soon() { this.timer ??= setTimeout(() => void this.impacts.next(() => this.look()), this.wait).unref(); }

  private open(): Overlap[] {
    return (this.db.prepare('SELECT o.data FROM overlaps o JOIN agents a ON a.id = o.one WHERE o.open AND a.project = ? ORDER BY o.rowid').all(this.engine.project()?.path ?? '') as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  private announce() { this.engine.announce({ kind: 'overlaps', overlaps: this.open() }); }

  /** Its work landed or is gone. The next look finds what is left, for the others on top of what landed. */
  private end(agentId: string) {
    this.last = '';
    this.soon();
    this.previews?.drop(agentId);
    if (this.db.prepare('UPDATE overlaps SET open = 0 WHERE open AND (one = ? OR two = ?)').run(agentId, agentId).changes) this.announce();
  }

  private editing(a: Agent) { return a.access === 'write' && a.status !== 'canceled' && !!a.worktree && existsSync(a.worktree) && this.impacts.active(a); }

  private async look() {
    this.timer = null;
    const repo = this.engine.project()?.path, agents = this.engine.agents().filter((a) => this.editing(a));
    if (!repo || (agents.length < 2 && !this.open().length)) return;
    const busy = this.busy;
    this.busy = new Set();
    for (const { id, base, worktree } of agents) if (busy.has(id) || this.seen.get(id)?.base !== base) {
      try {
        const head = await snapshot(worktree!, base);
        const [tree, before] = (await git(worktree!, ['rev-parse', `${head}^{tree}`, `${base}^{tree}`])).trim().split('\n');
        this.seen.set(id, { base, head, tree, edited: tree !== before });
      } catch { this.busy.add(id); /* it may be writing files at this very moment, so the next look tries again */ }
    }
    const work = agents.flatMap(({ id, base }) => { const s = this.seen.get(id); return s?.edited && s.base === base ? [{ agent: id, ...s }] : []; });
    const now = work.map((w) => `${w.agent} ${w.base} ${w.tree}`).join('\n');
    if (now === this.last) return;
    const landed = work.length < 2 ? '' : (await target(repo)).commit;
    const found = work.length < 2 ? [] : await this.impacts.ask<Overlap[]>('collide', { repo, target: landed, work });
    if (this.engine.project()?.path !== repo) return;
    this.last = now;
    this.landed = landed;
    // That took a while, and one of them may have landed or stopped since.
    const still = new Set(work.filter((w) => { const a = this.engine.agent(w.agent); return this.editing(a) && a.base === w.base; }).map((w) => w.agent));
    this.keep(repo, found.filter((o) => o.agents.every((id) => still.has(id))));
    this.previews?.look(landed, [...Map.groupBy(this.open(), (o) => o.agents.toSorted().join()).values()].map((overlaps): Pair => {
      const agents = overlaps[0].agents.toSorted() as [string, string];
      return { agents, work: [this.seen.get(agents[0])!, this.seen.get(agents[1])!], overlaps };
    }));
  }

  /** Makes these the open ones, and tells both agents about each that is new. */
  private keep(repo: string, found: Overlap[]) {
    const before = JSON.stringify(this.open());
    const key = (o: Overlap): [string, string, string] => { const [one, two] = o.agents.toSorted(); return [one, two, o.id]; };
    const fresh = found.filter((o) => this.db.prepare("INSERT OR IGNORE INTO overlaps VALUES (?, ?, ?, '', 0)").run(...key(o)).changes);
    this.db.prepare('UPDATE overlaps SET open = 0 WHERE open AND one IN (SELECT id FROM agents WHERE project = ?)').run(repo);
    for (const o of found) this.db.prepare('UPDATE overlaps SET data = ?, open = 1 WHERE one = ? AND two = ? AND id = ?').run(JSON.stringify(o), ...key(o));
    for (const pair of Map.groupBy(fresh, (o) => key(o).slice(0, 2).join()).values()) for (const id of pair[0].agents) {
      // Quiet: it is no reason for a turn. An agent at work also gets it with the answer of check_change or submit_change.
      this.engine.tell(id, this.words(id, pair), undefined, false);
    }
    if (JSON.stringify(this.open()) !== before) this.announce();
  }

  private words(me: string, all: Overlap[]) {
    const names = new Map(this.engine.agents().map((a) => [a.id, a])), others = [...new Set(all.flatMap((o) => o.agents).filter((id) => id !== me))].map((id) => names.get(id)!);
    const lines = [...others.map((a) => `${a.name} works on: ${a.title}`), ...all.slice(0, 8).map((o) => `- ${overlapText(o, (id) => names.get(id)!.name)}`), all.length > 8 ? `${all.length - 8} more are not shown.` : ''];
    const who = others.map((a) => a.name).join(' and ');
    return `Your edits overlap with unlanded work of ${who}. You are ${names.get(me)!.name}.\n\n${asData('What overlaps', lines.filter(Boolean).join('\n'))}\n\nKeep to your own part, and do not undo or repeat the other's work. If it is not clear who does what, agree on it with ${who} through send_message if you have that tool. Whoever lands second is tested with the other's code.${this.previews?.ask(me, all, this.landed) ?? ''}`;
  }

  /** What is still open for this agent. */
  private aside(id: string) {
    const mine = this.open().filter((o) => o.agents.includes(id));
    return [mine.length ? this.words(id, mine) : '', this.previews?.words(id)].filter(Boolean).join('\n\n');
  }
}
