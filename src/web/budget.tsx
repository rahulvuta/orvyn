import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { amount, COUNTS, spent } from '../shared/budget.ts';
import type { Agent } from '../shared/types.ts';
import { get, post } from './api.ts';
import { count, useAction } from './panels.tsx';

/** What a budget field holds: null when empty, undefined when it cannot be read. */
export const budgetOf = (text: string) => (text.trim() ? amount(text) : null);

const Amount = ({ text, onChange, label }: { text: string; onChange(text: string): void; label: string }) => (
  <input aria-label={label} aria-invalid={budgetOf(text) === undefined} value={text} onChange={(e) => onChange(e.target.value)} placeholder="No limit, or for example 200k" spellCheck={false} autoComplete="off" />
);

/** For a form that starts something. Folded away, as most work needs no limit. */
export function BudgetField({ text, onChange, plan = false }: { text: string; onChange(text: string): void; plan?: boolean }) {
  return (
    <details className="budget-field">
      <summary>
        Token budget <small>{text.trim() || 'No limit'}</small>
      </summary>
      <Amount text={text} onChange={onChange} label="Token budget" />
      <small>
        {plan ? 'For all its agents and their reviewers together, but not its manager. ' : ''}
        {COUNTS} At the limit {plan ? 'the plan' : 'it'} pauses and asks you. It can go somewhat over, because usage is reported after each step or only at the end of a turn.
      </small>
      {budgetOf(text) === undefined && <small className="error">Write an amount such as 200000, 200k or 1.5m.</small>}
    </details>
  );
}

type Of = { path: string; budget: number | null; used: number };
const save = (path: string, budget: number | null) => post(`${path}/budget`, { budget });

/** The budget of something that exists, and where to change it. */
export function Budget({ path, budget, used }: Of) {
  const [text, setText] = useState<string | null>(null);
  const { busy, run, error } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await save(path, budgetOf(text!)!); setText(null); });
  };
  return text === null ? (
    <p className="muted budget">
      {budget !== null && `${count(used)} of ${count(budget)} budget tokens used`}
      <button className="quiet" onClick={() => setText(budget === null ? '' : count(budget))}>{budget === null ? 'Set a token budget' : 'Change'}</button>
    </p>
  ) : (
    <form className="budget-edit" onSubmit={submit}>
      <div className="row">
        <span className="grow"><Amount text={text} onChange={setText} label="Token budget" /></span>
        <button className="primary" disabled={busy || budgetOf(text) === undefined}>{text.trim() ? 'Set' : 'No limit'}</button>
        <button type="button" className="quiet" onClick={() => setText(null)}>Cancel</button>
      </div>
      <small>{COUNTS} {count(used)} used so far.</small>
      {error}
    </form>
  );
}

/** Asks what to do when a budget is used up. `children` is the way to stop. */
export function BudgetReached({ path, budget, used, who, children }: Of & { budget: number; who: string; children?: ReactNode }) {
  const { busy, run, error } = useAction();
  return (
    <article className="approval budget-reached">
      <p><strong>{who}</strong> reached its budget of {count(budget)} tokens</p>
      <p className="muted">It used {count(used)}, counting new input and output but not input read from cache. Nothing starts for it until you add more.</p>
      {error}
      <div className="row">
        {children}
        <button className="needs" disabled={busy} onClick={() => run(() => save(path, used + budget))}>Add {count(budget)} more</button>
      </div>
    </article>
  );
}

export const stopForGood = async (a: Agent) => {
  if (confirm(`Stop ${a.name} for good? Its changes are kept, but it can't be continued. If it leads a plan, that plan is canceled and its team stops too.`)) await post(`agents/${a.id}/stop`);
};

/** Nothing while the agent has tokens left or is still busy. */
export function AgentBudgetReached({ agent }: { agent: Agent }) {
  const { busy, run, error } = useAction();
  const used = spent(agent.usage);
  if (agent.budget === null || used < agent.budget || ['queued', 'running', 'canceled'].includes(agent.status)) return null;
  return (
    <BudgetReached path={`agents/${agent.id}`} budget={agent.budget} used={used} who={agent.name}>
      {error}
      <button disabled={busy} onClick={() => run(() => stopForGood(agent))}>Stop it</button>
    </BudgetReached>
  );
}

/** What the agents of a plan have used together. Read again whenever one reports usage. */
export function usePlanUse(id: number, budget: number | null, agents: Agent[]) {
  const [used, setUsed] = useState(0);
  const total = agents.reduce((sum, a) => sum + spent(a.usage), 0);
  useEffect(() => {
    if (budget !== null) void get<{ used: number }>(`plans/${id}/used`).then((r) => setUsed(r.used), () => {});
  }, [id, budget, total]);
  return used;
}
