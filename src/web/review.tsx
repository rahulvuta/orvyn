import { useEffect, useState } from 'react';
import type { Agent, Change, Review } from '../shared/types.ts';
import { get, post } from './api.ts';
import { useAction } from './panels.tsx';

const VERDICT: Record<Review['verdict'], string> = { open: 'No verdict yet', approved: 'Approved', changes_requested: 'Asked for changes', skipped: 'You did not wait for it' };

/** What the user can do while a review holds a change back. */
export function ReviewActions({ change: c, author }: { change: Change; author?: string }) {
  const { busy, run, error } = useAction();
  if (c.state !== 'submitted' || !['pending', 'changes_requested', 'stuck'].includes(c.review)) return null;
  const act = (action: string) => run(() => post(`changes/${c.id}/${action}`));
  const asks = c.detail.includes('asks for changes');
  return (
    <>
      <div className="row">
        {c.review === 'stuck' && asks && <button className="needs" disabled={busy} onClick={() => act('revise')}>Send back to {author ?? 'the author'}</button>}
        {c.review === 'stuck' && <button disabled={busy} onClick={() => act('review')}>Ask for the review again</button>}
        <button disabled={busy} onClick={() => act('accept')}>Continue without approval</button>
      </div>
      {error}
    </>
  );
}

export function ReviewCard({ change: c, onOpen }: { change: Change; onOpen(): void }) {
  return (
    <article className="approval">
      <p>The review of <strong>#{c.id}</strong> needs you</p>
      <p>{c.summary}</p>
      <p className="muted">{c.detail}.</p>
      <ReviewActions change={c} />
      <div className="row"><button onClick={onOpen}>See the change</button></div>
    </article>
  );
}

/** The reviews of this change and of the versions it replaced, newest first. */
export function Reviews({ focus,change: c, agents }: {focus(id:string):void; change: Change; agents: Agent[] }) {
  const [found, setFound] = useState<Review[]>([]);
  const { run, error } = useAction();
  useEffect(() => { void run(async () => setFound(await get(`changes/${c.id}/reviews`))); }, [c.id, c.review, c.at]);
  return (
    <>
      {error}
      {found.length > 0 && <h3>Review</h3>}
      {found.toReversed().map((r) => {
        const who = agents.find((a) => a.id === r.reviewer);
        return (
          <div key={r.change} className="review">
            <p><strong>#{r.change}</strong> {VERDICT[r.verdict]}{who && <span className="muted">, {who.name} ({who.role})</span>}</p>
            {who&&<button onClick={()=>focus(who.id)}>Open {who.name}</button>}
            {r.summary && <p>{r.summary}</p>}
            {r.findings.map((f, i) => <div key={i} className="finding"><p className="code">{f.file}:{f.line}</p><pre>{f.code}</pre><p>{f.problem}</p></div>)}
          </div>
        );
      })}
    </>
  );
}
