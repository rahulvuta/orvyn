import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Commit } from '../shared/recovery.ts';
import type { Agent, Change, CheckResult, State, Validation } from '../shared/types.ts';
import type { Label } from './App.tsx';
import { get, post } from './api.ts';
import { Cause, FileReach, Reach, type Found, type Marks } from './impact.tsx';
import { FileDiff, NAMES, Stat, useAction } from './panels.tsx';
import type { Past } from './recovery.tsx';
import { keyOf } from './sessions.tsx';
import { parseDiff, type DiffFile } from './diff.ts';
import { byRisk, type Part, type RiskFile } from './risk.ts';
import { reveal, ago, Mark, Emblem } from './ui.tsx';
import { Check as Tick, CheckCircle2, ChevronLeft, ChevronRight, Copy, FileCode2, FlaskConical, GitBranch, GitCommitHorizontal, GitMerge, XCircle, FileDown } from 'lucide-react';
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
      {!state.project!.checkCommand && <p className="line-note">Nothing can land until Orvyn knows how to test this repository. <button onClick={onSettings}>Set the test command</button></p>}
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

/** The queue: every handed-in change and recent commit, the selected one's code, and the evidence around it. */
export function ChangesPage({
  state,
  past,
  id,
  select,
  focus,
  onShow,
  settings,
}: {
  state: State;
  past: Past;
  id: number | string | undefined;
  select(id: number | string): void;
  focus(id: string): void;
  onShow(marks: Marks): void;
  settings(): void;
}) {
  const [filter, filterBy] = useState('All');
  const [shown, showMore] = useState(30);
  const choices = state.changes.toReversed().filter((c) => filter === 'All' || open(c) === (filter === 'Open'));
  const commit = typeof id === 'string' ? past.commits.find((x) => x.hash.startsWith(id)) : undefined;
  // The one you picked stays, even when it lands out of the filtered list.
  const c = commit ? undefined : (state.changes.find((c) => c.id === id) ?? choices[0]);
  const picked = commit ?? (c ? undefined : past.commits[0]);
  const pick = (id: number | string) => {
    select(id);
    reveal('.diff-panel');
  };
  const filesOf = useDiffs(choices);
  /** The conversation that made a commit, when its own record shows the hash. */
  const maker = (x: Commit) => past.summaries.find(({ row }) => row.commits?.some((h) => x.hash.startsWith(h)));
  return (
    <>
      <section className="surface proposals">
        <div className="scroll">
          <header className="row">
            <h2 className="grow">
              Proposals <span>{choices.length}</span>
            </h2>
            {state.changes.length > 0 && (
              <select aria-label="Filter changes" value={filter} onChange={(e) => filterBy(e.target.value)}>
                <option>All</option>
                <option>Open</option>
                <option>Closed</option>
              </select>
            )}
          </header>
          {choices.map((x) => {
            const agent = state.agents.find((a) => a.id === x.agentId);
            const files = filesOf(x);
            const tag = changeLabel(x);
            return (
              <button className="proposal" key={x.id} aria-pressed={x === c} onClick={() => pick(x.id)}>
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
          {!choices.length && (
            <div className="no-proposals">
              <p>{filter === 'All' ? 'When an Orvyn agent hands in work, it is tested here with everything else before it lands.' : 'No changes here.'}</p>
              {!state.project!.checkCommand && <button onClick={settings}>Set the test command</button>}
            </div>
          )}
          <header className="row">
            <h2 className="grow">
              Recent commits <span>{past.commits.length}</span>
            </h2>
          </header>
          <ol className="commit-list">
            {past.commits.slice(0, shown).map((x) => {
              const by = maker(x);
              return (
                <li key={x.hash}>
                  <button className="commit" aria-pressed={x === picked} onClick={() => pick(x.hash)}>
                    <span className="commit-dot" data-provider={by?.session.provider} />
                    <span className="proposal-text">
                      <span className="commit-subject">{x.subject}</span>
                      <span className="proposal-meta">
                        <code>{x.hash.slice(0, 7)}</code>
                        {ago(x.at)}
                        {x.files > 0 && <Stat added={x.added} removed={x.removed} />}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {past.commits.length > shown && <button className="quiet" onClick={() => showMore(shown + 30)}>Show more</button>}
          {!past.commits.length && <p className="muted">{past.loading ? 'Reading commits…' : past.errors.find((e) => e.startsWith('Git')) ?? 'No commits yet.'}</p>}
        </div>
      </section>
      {picked ? (
        <CommitPanel key={picked.hash} commit={picked} project={past.project} maker={maker(picked)} title={past.titleOf} focus={focus} onShow={onShow} />
      ) : c ? (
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
            <Emblem size={56} busy={past.loading} />
            {past.loading ? 'Reading commits…' : 'Nothing has been committed or handed in yet.'}
          </div>
        </section>
      )}
    </>
  );
}

/** One file with what could break other code first. The routine rest is folded behind its count. */
function Parts({ file, parts, all }: { file: DiffFile; parts: Part[]; all: boolean }) {
  const routine = parts.filter((p) => !p.level), lines = routine.reduce((n, p) => n + p.lines.filter((l) => l.kind === '+' || l.kind === '-').length, 0);
  const code = (list: Part[]) => list.map((p, i) => (
    <section className="part" data-level={p.level} key={i}>
      {p.why.map((w) => <p key={w}>{w}</p>)}
      <FileDiff file={{ ...file, lines: p.lines }} />
    </section>
  ));
  return (
    <>
      {code(parts.filter((p) => p.level))}
      {routine.length > 0 && (
        <details className="routine" key={String(all)} open={all}>
          <summary><ChevronRight />{routine.length} routine {routine.length === 1 ? 'change' : 'changes'}{lines > 0 && `, ${lines} ${lines === 1 ? 'line' : 'lines'}`}</summary>
          {code(routine)}
        </details>
      )}
    </>
  );
}

/** One change as tabs of files, with the picked one's lines below. Files sorted by risk come with their parts, and routine ones are folded unless `open`, or if there is nothing else to show. */
function DiffPanel({ head, files: every, empty, open, children }: { head: ReactNode; files: (DiffFile & Partial<RiskFile>)[]; empty: ReactNode; open?: boolean; children?: ReactNode }) {
  const [shown, show] = useState('');
  const [chosen, showAll] = useState<boolean>();
  const [more, showMore] = useState(false);
  const vital = every.filter((f) => f.level !== 0), folded = every.length - vital.length;
  const all = chosen ?? (open || !vital.length);
  const files = all || more || !vital.length ? every : vital;
  const at = Math.max(0, files.findIndex((f) => f.path === shown));
  const file = files[at];
  const step = (by: number) => show(files[(at + by + files.length) % files.length].path);
  const tab = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    tab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [at]);
  return (
    <section className="surface column grow diff-panel">
      <header className="change-head">{head}</header>
      {files.length > 0 && (
        <div className="file-tabs" role="tablist" aria-label="Changed files">
          {files.map((f) => (
            <button role="tab" key={f.path} ref={f === file ? tab : undefined} aria-selected={f === file} title={f.path} onClick={() => show(f.path)}>
              <FileCode2 />
              {f.path.split('/').at(-1)}
              {f.level === 2 && <i role="img" aria-label="May break other code" />}
            </button>
          ))}
          {files.length < every.length && <button onClick={() => showMore(true)}>+{folded} routine {folded === 1 ? 'file' : 'files'}</button>}
        </div>
      )}
      {file && (
        <div className="file-bar">
          <span className="grow code">{file.path}</span>
          <Stat added={file.added} removed={file.removed} />
          {every.some((f) => f.parts?.some((p) => !p.level)) && <button className="quiet" onClick={() => { showAll(!all); showMore(false); }}>{all ? 'Fold routine' : 'Unfold all'}</button>}
          {files.length > 1 && (
            <span className="file-steps">
              <button aria-label="Previous file" onClick={() => step(-1)}><ChevronLeft /></button>
              <small>{at + 1} of {files.length}</small>
              <button aria-label="Next file" onClick={() => step(1)}><ChevronRight /></button>
            </span>
          )}
        </div>
      )}
      <div className="diff-body" key={file?.path}>{file?.parts ? <Parts file={file} parts={file.parts} all={all || (more && !file.level)} /> : file ? <FileDiff file={file} /> : <div className="pad muted">{empty}</div>}</div>
      {children}
    </section>
  );
}

function CommitPanel({ commit: x, project, maker, title, focus, onShow }: { commit: Commit; project: string; maker?: Past['summaries'][number]; title: Past['titleOf']; focus(id: string): void; onShow(marks: Marks): void }) {
  const [diff, setDiff] = useState<string>();
  const [copied, copy] = useState(false);
  const { run, error } = useAction();
  useEffect(() => { void run(async () => setDiff((await post<{ diff: string }>('repository-history', { project, provider: 'git', hash: x.hash })).diff)); }, []);
  const files = useMemo(() => (diff ? parseDiff(diff) : []), [diff]);
  const most = Math.max(1, ...files.map((f) => f.added + f.removed));
  return (
    <>
      <DiffPanel
        head={
          <>
            <h2 className="grow">{x.subject}</h2>
            <p className="muted">{x.author}, {ago(x.at)}</p>
          </>
        }
        files={files}
        empty={error || (diff === undefined ? 'Reading the commit…' : 'No file changes recorded.')}
      />
      <aside className="surface validation">
        <div className="scroll">
          <h2><GitCommitHorizontal />Commit</h2>
          <button className="copy-line" onClick={() => void navigator.clipboard.writeText(x.hash).then(() => copy(true))}>
            <code>{x.hash.slice(0, 12)}</code>
            {copied ? <Tick /> : <Copy />}
          </button>
          <p className="muted">{new Date(x.at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
          {maker && (
            <section>
              <h3>Made by</h3>
              <button className="assignee" onClick={() => focus(keyOf(maker.session))}>
                <Mark provider={maker.session.provider} />
                <span><strong>{NAMES[maker.session.provider]}</strong><small>{title(maker.session, maker.row)}</small></span>
              </button>
            </section>
          )}
          {files.length > 0 && (
            <section>
              <h3>{files.length} {files.length === 1 ? 'file' : 'files'} <Stat added={files.reduce((n, f) => n + f.added, 0)} removed={files.reduce((n, f) => n + f.removed, 0)} /></h3>
              <ul className="weights">
                {files.toSorted((a, b) => b.added + b.removed - a.added - a.removed).slice(0, 8).map((f) => (
                  <li key={f.path} title={f.path}>
                    <span className="code">{f.path.split('/').slice(-2).join('/')}</span>
                    <span className="weight" style={{ width: `${Math.max(4, ((f.added + f.removed) / most) * 100)}%` }}><i style={{ flex: f.added }} /><i style={{ flex: f.removed }} /></span>
                  </li>
                ))}
              </ul>
              {files.length > 8 && <small>And {files.length - 8} smaller ones</small>}
            </section>
          )}
          <FileReach files={files.map((f) => f.path)} title={x.hash.slice(0, 7)} onShow={onShow} />
        </div>
      </aside>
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

/** Saves the report of a blocked change as one file. */
const Export = ({ of }: { of: number }) => (
  <a className="button" href={`/api/changes/${of}/report`} download>
    <FileDown />
    Export report
  </a>
);

function ChangePanel({ focus, change: c, agent, agents, onShow }: {focus(id:string):void; change: Change; agent?: Agent; agents: Agent[]; onShow(marks: Marks): void }) {
  const [found, setFound] = useState<{ validation: Validation | null; diff: string; reports: { own: boolean; earlier?: number } } | null>(null);
  const [reach, setReach] = useState<Found | null>(null);
  const loading = useAction();
  const { busy, run, error } = useAction();
  const load = () => loading.run(async () => { const [change, impact] = await Promise.all([get<NonNullable<typeof found>>(`changes/${c.id}`), get<Found>(`changes/${c.id}/impact`)]); setFound(change); setReach(impact); });
  useEffect(() => { void load(); }, [c]);
  const v = c.state === 'validating' || c.state === 'submitted' ? null : found?.validation;
  const tag = changeLabel(c);
  const act = (action: string) => run(async () => { await post(`changes/${c.id}/${action}`); await load(); });
  const files = useMemo(() => { const read = found ? parseDiff(found.diff) : []; return byRisk(read, reach?.impact ?? null) ?? read; }, [found, reach]);
  const rows = v ? ([['This change by itself', v.alone], ['The landed code by itself', v.before], ['Both together', v.together]] as const).filter(([, r]) => r) : [];
  return (
    <>
      <DiffPanel
        head={
          <>
            <h2 className="grow">{c.summary}</h2>
            <span className="chip" data-tone={tag.tone}>{tag.text}</span>
            <p className="muted">#{c.id} by {agent?.name}{c.detail && <>. {c.detail}</>}{c.state === 'validating' && <>, <Seconds since={c.at} /></>}. <span className="code">{c.base.slice(0,8)} → {c.head.slice(0,8)}</span></p>
          </>
        }
        files={files}
        empty={loading.error || (loading.busy ? 'Reading the change…' : 'No difference to show.')}
        // New code that nothing uses yet counts as routine, and is often what does not fit.
        open={c.state === 'blocked'}
      >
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
      </DiffPanel>
      <aside className="surface validation">
        <div className="scroll">
          <h2><FlaskConical />Validation</h2>
          {found?.reports.earlier && (
            <div className="before">
              <p>It was blocked before, as #{found.reports.earlier}.</p>
              <Export of={found.reports.earlier} />
            </div>
          )}
          {!v?.together && <p className="muted">{c.state === 'validating' ? 'Running checks…' : 'No combined test result available.'}</p>}
          {v?.sentAt && c.state === 'blocked' && <p className="muted">{agent?.name} has this evidence and the landed code, and can hand in a fixed version.</p>}
          {v && v.conflicts.length > 0 && <div><h3>Git could not merge</h3>{v.conflicts.map((f) => <p key={f} className="code">{f}</p>)}</div>}
          {v?.early && <p className="muted">Only the tests it affects ran, to fail sooner. Your full check runs once they pass.</p>}
          {rows.map(([name, r]) => <Check key={name} name={name} result={r!} />)}
          {c.state === 'blocked' && <Cause impact={reach?.impact ?? null} output={v?.together?.output ?? ''} />}
          <Reach change={c} found={reach} agents={agents} output={v?.together?.output ?? ''} onShow={onShow} />
          <Reviews focus={focus} change={c} agents={agents} />
        </div>
        <footer>
          <ReviewActions change={c} author={agent?.name} />
          {error}
          <div className="row">
            {found?.reports.own && <Export of={c.id} />}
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
