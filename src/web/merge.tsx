import { useEffect, useState } from 'react';
import type { Agent, Change, CheckResult, State, Validation } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';
import { Cause, Reach, type Found, type Marks } from './impact.tsx';
import { FileDiff, Stat, useAction } from './panels.tsx';
import { parseDiff, type DiffFile } from './diff.ts';
import { ago, Mark, Emblem } from './ui.tsx';
import { CheckCircle2, FileCode2, FlaskConical, GitBranch, GitMerge, History, XCircle } from 'lucide-react';
import { ReviewActions, Reviews } from './review.tsx';

export function changeLabel(c: Change): Label {
  switch (c.state) {
    case 'submitted': return c.review === 'pending' ? { text: 'In review', tone: 'working' } : c.review === 'stuck' ? { text: 'Review needs you', tone: 'needs' } : c.review === 'changes_requested' ? { text: 'Changes requested', tone: 'bad' } : { text: 'In line', tone: 'idle' };
    case 'validating': return { text: 'Testing', tone: 'working' };
    case 'awaiting': return { text: 'Ready to land', tone: 'needs' };
    case 'blocked': return { text: 'Blocked', tone: 'bad' };
    case 'landed': return { text: 'Landed', tone: 'done' };
    case 'canceled': case 'replaced': return { text: 'Canceled', tone: 'idle' };
  }
}

const Seconds = ({ since }: { since: number }) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <>{Math.max(0, Math.round((now - since) / 1000))} s</>;
};

/** Changes travel left to right into the branch. Blocked ones step out of line until they are fixed. */
export function MergeLine({ state, onOpen, onSettings }: { state: State; onOpen(id: number): void; onSettings(): void }) {
  const open = state.changes.filter((c) => c.state !== 'landed' && c.state !== 'canceled');
  const landed = state.changes.filter((c) => c.state === 'landed');
  const order = (c: Change) => (['awaiting', 'validating'].includes(c.state) ? 2 : c.state === 'submitted' ? 1 : 0);
  // The one closest to landing sits next to the branch.
  const line = [...open].sort((a, b) => order(a) - order(b) || b.id - a.id);
  return (
    <section className="line" aria-label="Merge line">
      <h2>Merge line</h2>
      {!state.project!.checkCommand && <p className="line-note">Nothing can land until Orvyn knows how to test this repository. <button onClick={onSettings}>Set a check command</button></p>}
      <ol>
        {line.map((c) => {
          const tag = changeLabel(c);
          return (
            <li key={c.id}><button className="change" data-tone={tag.tone} onClick={() => onOpen(c.id)} title={[c.summary, c.detail, c.impact].filter(Boolean).join('\n')}>
              <strong>#{c.id}</strong> <span className="change-text">{c.summary}</span>
              <span className="status" data-tone={tag.tone}>{tag.text}{c.state === 'validating' && <> <Seconds since={c.at} /></>}</span>
              {c.impact && <span className="change-impact">{c.impact}</span>}
            </button></li>
          );
        })}
        {!line.length && state.project!.checkCommand && <li className="muted">Submit an agent's work and it is tested here before it lands.</li>}
      </ol>
      <p className="branch"><span className="code">orvyn/integration</span> <span className="muted">{landed.length ? `${landed.length} landed` : 'nothing landed yet'}</span></p>
    </section>
  );
}

export function Commits({ commits, all }: { commits: { hash: string; subject: string; author: string; at: number }[]; all(): void }) {
  if (!commits.length) return null;
  return (
    <section className="commits" aria-label="Recent commits">
      <h2>
        <History />
        Recent commits
      </h2>
      <ol>
        {commits.slice(0, 3).map((c) => (
          <li key={c.hash}>
            <code>{c.hash.slice(0, 7)}</code>
            <span>
              <strong>{c.subject}</strong>
              <small>
                {c.author} · {ago(c.at)}
              </small>
            </span>
          </li>
        ))}
      </ol>
      <button onClick={all}>View history</button>
    </section>
  );
}

export function LandCard({ change: c, onOpen }: { change: Change; onOpen(): void }) {
  const { busy, run, error } = useAction();
  return (
    <article className="approval">
      <p><strong>#{c.id}</strong> is ready to land</p>
      <p>{c.summary}</p>
      <p className="muted">{c.review === 'approved' ? 'An agent from the other provider approved it.' : 'No agent approved it.'} {c.detail}.{c.impact && ` Predicted: ${c.impact}.`} Landing moves <span className="code">orvyn/integration</span>, not your own branch.</p>
      {error}
      <div className="row"><button onClick={onOpen}>See the change</button><button className="needs" disabled={busy} onClick={() => run(() => post(`changes/${c.id}/land`))}>Land it</button></div>
    </article>
  );
}

/** Each listed change's files, read once per version. */
function useDiffs(changes: Change[]) {
  const [found, setFound] = useState<Record<string, DiffFile[]>>({});
  const wanted = changes.slice(0, 30).map((c) => `${c.id}:${c.head}`);
  useEffect(() => {
    for (const key of wanted)
      if (!found[key])
        void get<{ diff: string }>(`changes/${key.split(':')[0]}`).then(
          (r) => setFound((old) => ({ ...old, [key]: parseDiff(r.diff) })),
          () => {},
        );
  }, [wanted.join()]);
  return (c: Change) => found[`${c.id}:${c.head}`];
}

const open = (c: Change) => !['landed', 'canceled'].includes(c.state);

/** The queue: every handed-in change, the selected one's code, and the evidence for or against landing it. */
export function ChangesPage({
  state,
  id,
  select,
  focus,
  onShow,
}: {
  state: State;
  id: number | undefined;
  select(id: number): void;
  focus(id: string): void;
  onShow(marks: Marks): void;
}) {
  const [filter, filterBy] = useState('All');
  const choices = state.changes.toReversed().filter((c) => filter === 'All' || open(c) === (filter === 'Open'));
  // The one you picked stays, even when it lands out of the filtered list.
  const c = state.changes.find((c) => c.id === id) ?? choices[0];
  const filesOf = useDiffs(choices);
  return (
    <>
      <section className="surface proposals">
        <header className="row">
          <h2 className="grow">
            Proposals <span>{choices.length}</span>
          </h2>
          <select aria-label="Filter changes" value={filter} onChange={(e) => filterBy(e.target.value)}>
            <option>All</option>
            <option>Open</option>
            <option>Closed</option>
          </select>
        </header>
        <div className="scroll">
          {choices.map((x) => {
            const agent = state.agents.find((a) => a.id === x.agentId);
            const files = filesOf(x);
            const tag = changeLabel(x);
            return (
              <button className="proposal" key={x.id} aria-pressed={x === c} onClick={() => select(x.id)}>
                {agent && <Mark provider={agent.provider} />}
                <span className="proposal-text">
                  <span className="proposal-who">
                    <strong>{agent?.name}</strong>
                    <span className="chip" data-tone={tag.tone}>
                      {tag.text}
                    </span>
                  </span>
                  <span className="proposal-what">{x.summary}</span>
                  <span className="proposal-meta">
                    <GitBranch />
                    {agent?.branch}
                  </span>
                  {files && (
                    <span className="proposal-meta">
                      <FileCode2 />
                      {files.length} {files.length === 1 ? 'file' : 'files'}
                      <Stat added={files.reduce((n, f) => n + f.added, 0)} removed={files.reduce((n, f) => n + f.removed, 0)} />
                    </span>
                  )}
                </span>
              </button>
            );
          })}
          {!choices.length && <p className="muted">No changes here.</p>}
        </div>
      </section>
      {c ? (
        <ChangePanel
          key={c.id}
          change={c}
          agent={state.agents.find((a) => a.id === c.agentId)}
          agents={state.agents}
          focus={focus}
          onShow={onShow}
        />
      ) : (
        <section className="surface column grow">
          <div className="placeholder">
            <Emblem size={56} />
            Nothing has been handed in yet.
          </div>
        </section>
      )}
    </>
  );
}

function Check({ name, result: r }: { name: string; result: CheckResult }) {
  const passed = r.code === 0;
  return (
    <details className="check" data-passed={passed} open={!passed}>
      <summary>
        {passed ? <CheckCircle2 /> : <XCircle />}
        <span className="grow">{name}</span>
        <small>
          {passed ? 'Passed' : 'Failed'}, {(r.ms / 1000).toFixed(1)} s
        </small>
      </summary>
      <p className="code">{r.command}</p>
      <pre className="output">{r.output || 'No output.'}</pre>
    </details>
  );
}

function ChangePanel({ focus, change: c, agent, agents, onShow }: {focus(id:string):void; change: Change; agent?: Agent; agents: Agent[]; onShow(marks: Marks): void }) {
  const [found, setFound] = useState<{ validation: Validation | null; diff: string } | null>(null);
  const [reach, setReach] = useState<Found | null>(null);
  const [shown, show] = useState('');
  const loading = useAction();
  const { busy, run, error } = useAction();
  const load = () => loading.run(async () => { const [change, impact] = await Promise.all([get<NonNullable<typeof found>>(`changes/${c.id}`), get<Found>(`changes/${c.id}/impact`)]); setFound(change); setReach(impact); });
  useEffect(() => { void load(); }, [c]);
  const v = c.state === 'validating' || c.state === 'submitted' ? null : found?.validation;
  const tag = changeLabel(c);
  const act = (action: string) => run(async () => { await post(`changes/${c.id}/${action}`); await load(); });
  const files = found ? parseDiff(found.diff) : [];
  const file = files.find((f) => f.path === shown) ?? files[0];
  const rows = v ? ([['This change by itself', v.alone], ['The landed code by itself', v.before], ['Both together', v.together]] as const).filter(([, r]) => r) : [];
  return (
    <>
      <section className="surface column grow diff-panel">
        <header className="change-head">
          <h2 className="grow">{c.summary}</h2>
          <span className="chip" data-tone={tag.tone}>{tag.text}</span>
          <p className="muted">#{c.id} by {agent?.name}{c.detail && <>. {c.detail}</>}{c.state === 'validating' && <>, <Seconds since={c.at} /></>}. <span className="code">{c.base.slice(0,8)} → {c.head.slice(0,8)}</span></p>
        </header>
        {files.length > 0 && (
          <div className="file-tabs" role="tablist" aria-label="Changed files">
            {files.map((f) => (
              <button role="tab" key={f.path} aria-selected={f === file} title={f.path} onClick={() => show(f.path)}>
                <FileCode2 />
                {f.path.split('/').at(-1)}
              </button>
            ))}
          </div>
        )}
        {file && (
          <div className="file-bar">
            <span className="grow code">{file.path}</span>
            <Stat added={file.added} removed={file.removed} />
          </div>
        )}
        <div className="diff-body">
          {file ? <FileDiff file={file} /> : <p className="muted pad">{loading.busy ? 'Reading the change…' : 'No difference to show.'}</p>}
          {loading.error}
        </div>
        {c.state === 'blocked' && (
          <div className="callout">
            <XCircle />
            <span>
              <strong>Why it is blocked</strong>
              {c.detail}
              {c.impact && `. It ${c.impact}.`}
            </span>
          </div>
        )}
      </section>
      <aside className="surface validation">
        <div className="scroll">
          <h2><FlaskConical />Validation</h2>
          {!v?.together && <p className="muted">{c.state === 'validating' ? 'Running checks…' : 'No combined test result available.'}</p>}
          {v?.sentAt && c.state === 'blocked' && <p className="muted">{agent?.name} has this evidence and the landed code, and can hand in a fixed version.</p>}
          {v && v.conflicts.length > 0 && <div><h3>Git could not merge</h3>{v.conflicts.map((f) => <p key={f} className="code">{f}</p>)}</div>}
          {rows.map(([name, r]) => <Check key={name} name={name} result={r!} />)}
          {c.state === 'blocked' && <Cause impact={reach?.impact ?? null} output={v?.together?.output ?? ''} />}
          <Reach change={c} found={reach} agents={agents} output={v?.together?.output ?? ''} onShow={onShow} />
          <Reviews focus={focus} change={c} agents={agents} />
        </div>
        <footer>
          <ReviewActions change={c} author={agent?.name} />
          {error}
          <div className="row">
            {agent && <button onClick={() => focus(agent.id)}>Open {agent.name}</button>}
            {c.state === 'blocked' && v && !v.sentAt && agent?.status !== 'canceled' && <button className="primary" disabled={busy} onClick={() => act('send')}>Request a fix</button>}
            {c.state === 'awaiting' && <button className="primary" disabled={busy} onClick={() => act('land')}><GitMerge />Land it</button>}
            {['submitted', 'validating', 'awaiting', 'blocked'].includes(c.state) && <button className="quiet danger" disabled={busy} onClick={() => act('cancel')}>Cancel change</button>}
          </div>
        </footer>
      </aside>
    </>
  );
}
