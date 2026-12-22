import { useEffect, useRef, useState, type ReactNode } from 'react';
import { GitCommitHorizontal, RefreshCw, ArrowUpRight } from 'lucide-react';
import type { Commit, PastAction, Summary, RecordKind } from '../shared/recovery.ts';
import type { SavedSession } from '../shared/sessions.ts';
import type { Provider } from '../shared/types.ts';
import { asked, headline } from '../shared/title.ts';
import { post } from './api.ts';
import { keyOf, type LibraryState } from './sessions.tsx';
import { Mark } from './ui.tsx';
import { count, Diff, NAMES } from './panels.tsx';

type Batch = { rows: Summary[]; more: boolean };
const providers = ['claude', 'codex'] as const;
type Bucket = { project: string; commits?: Commit[]; claude?: Batch; codex?: Batch; errors: string[] };
/** What a session is really about, for the small model that names it. */
function noteOf(session: SavedSession, row: Summary) {
  const requests = row.actions.filter((a) => a.kind === 'request');
  const steps = row.actions.filter((a) => a.kind === 'task').slice(-10);
  return [
    `Conversation: ${session.title}`,
    row.recap ? 'What it was about: ' + row.recap : '',
    ...requests.slice(-6).map((a) => 'Asked: ' + a.text.slice(0, 220)),
    steps.length ? 'Steps: ' + steps.map((a) => a.text.slice(0, 60)).join('; ') : '',
    row.files?.length ? 'Files changed: ' + row.files.slice(-12).join(', ') : '',
  ].join('\n');
}
/** Whether its own title says anything. Codex gives some none, or one letter. */
const named = ({ title }: SavedSession) => title.length > 3 && asked(title) === title;
/** Grows by one as the requests double, so that a long conversation is not named again after every message. */
const sizeOf = (row: Summary) => Math.ceil(Math.log2(1 + row.actions.filter((a) => a.kind === 'request').length));
const nameKey = (row: Summary) => row.id + ':' + sizeOf(row);

export function usePast(library: LibraryState, needed: boolean) {
  const { project, enabled } = library;
  const [store, set] = useState<Bucket>({ project: '', errors: [] });
  const [round, reload] = useState(0);
  const [depth, load] = useState(0);
  const [loading, busy] = useState(false);
  const [requested, request] = useState('');
  useEffect(() => {
    if (needed) request(project);
  }, [needed, project]);
  useEffect(() => {
    set({ project, errors: [] });
    load(0);
  }, [project, enabled, round]);
  const readCommits = () =>
    post<{ rows: Commit[] }>('repository-history', { project, provider: 'git' }).then((r) => set((prev) => (prev.project === project ? { ...prev, commits: r.rows } : prev)));
  const readSessions = (provider: Provider, offset: number) =>
    post<Batch>('repository-history', { project, provider, offset }).then((data) =>
      set((prev) => {
        if (prev.project !== project) return prev;
        const rows = new Map((prev[provider]?.rows ?? []).map((row) => [row.id, row]));
        for (const row of data.rows) rows.set(row.id, row);
        // Reading the newest again says nothing about how far back the rest goes.
        return { ...prev, [provider]: { rows: [...rows.values()], more: offset || !prev[provider] ? data.more : prev[provider].more } };
      }),
    );
  useEffect(() => {
    if (!project || requested !== project) return;
    let gone = false;
    busy(true);
    const failed = (label: string) => () => {
      if (!gone) set((prev) => ({ ...prev, errors: [...prev.errors, label] }));
    };
    Promise.all([
      !depth && readCommits().catch(failed('Git history unavailable')),
      ...providers.map((p) => enabled && (!depth || store[p]?.more) && readSessions(p, depth * 5).catch(failed(NAMES[p] + ' history unavailable'))),
    ]).then(() => {
      if (!gone) busy(false);
    });
    return () => {
      gone = true;
    };
  }, [project, enabled, requested, round, depth]);
  // While a page that shows them is open, conversations that moved on are read again.
  const newest = useRef(0);
  newest.current = library.all[0]?.updated ?? 0;
  useEffect(() => {
    if (!needed || !project || !enabled) return;
    let read = Date.now();
    const timer = setInterval(() => {
      if (newest.current <= read) return;
      read = Date.now();
      for (const p of providers) readSessions(p, 0).catch(() => {});
      readCommits().catch(() => {});
    }, 20_000);
    return () => clearInterval(timer);
  }, [needed, project, enabled]);
  const valid = store.project === project;
  const summaries =
    valid && enabled
      ? providers.flatMap((provider) =>
          (store[provider]?.rows ?? []).flatMap((row) => {
            const session = library.results[provider]?.sessions.find((s) => s.id === row.id);
            return session ? [{ session, row }] : [];
          }),
        )
      : [];
  const [titles, name] = useState<Record<string, string>>({});
  // A conversation is titled after its start, so Claude's get a new name as they move on. Codex keeps its own where it has one: its limits are tighter.
  const wanted = summaries.filter(({ session, row }) => (session.provider === 'claude' || !named(session)) && !session.helper && !row.unavailable && !(nameKey(row) in titles) && (row.actions.some((a) => a.kind === 'request') || row.files?.length || row.recap));
  useEffect(() => {
    for (const provider of providers) {
      const items = wanted.filter((w) => w.session.provider === provider).slice(0, 20).map((w) => ({ key: w.row.id, size: sizeOf(w.row), text: noteOf(w.session, w.row) }));
      if (!items.length) continue;
      const at = (found: Record<string, string>) => Object.fromEntries(items.map((i) => [i.key + ':' + i.size, found[i.key] ?? '']));
      name((old) => ({ ...old, ...at({}) })); // asked once, whatever the answer
      void post<{ titles: Record<string, string> }>('titles', { provider, items }).then((r) => name((old) => ({ ...old, ...at(r.titles) })), () => {});
    }
  }, [wanted.map((w) => nameKey(w.row)).join()]);
  return {
    project,
    titleOf: (session: SavedSession, row: Summary) =>
      titles[nameKey(row)] || (named(session) ? headline(session.title) : headline(row.actions.find((a) => a.kind === 'request')?.text ?? '')) || session.title,
    loading: loading || library.loading,
    commits: valid ? (store.commits ?? []) : [],
    summaries,
    errors: valid ? store.errors : [],
    more: enabled && depth < 19 && providers.some((p) => store[p]?.more),
    next: () => load((n) => n + 1),
    refresh: () => {
      load(0);
      reload((n) => n + 1);
      library.refresh();
    },
  };
}

export type Past = ReturnType<typeof usePast>;
type Props = { past: Past; open: (id: string) => void };
const date = (ms: number) =>
  new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
function Controls({ past }: { past: Past }) {
  return (
    <>
      <div className="row">
        <button onClick={past.refresh} disabled={past.loading}>
          <RefreshCw />
          Refresh
        </button>
        {past.more && (
          <button onClick={past.next} disabled={past.loading}>
            Load older sessions
          </button>
        )}
        <small role="status">{past.loading ? 'Reading local history…' : past.summaries.length + ' sessions checked'}</small>
      </div>
      {past.errors.map((e, i) => (
        <small key={i} className="error">
          {e}
        </small>
      ))}
      {past.summaries.some((s) => s.row.partial) && <small>Some sessions have incomplete records or include only recent turns.</small>}
    </>
  );
}
export function PastUsage({ past, open }: Props) {
  const used = past.summaries.filter((s) => s.row.usage);
  return (
    <>
      <h2>Saved session usage</h2>
      <Controls past={past} />
      <p className="muted">
        Provider reports for local sessions. Forks can share history, so these figures are shown separately. Cached tokens are included
        in input.
      </p>
      {used.length > 0 && (
        <table className="usage">
          <thead>
            <tr>
              <th>Session</th>
              <th>Input</th>
              <th>Cached</th>
              <th>Output</th>
            </tr>
          </thead>
          <tbody>
            {used.map(({ session: s, row: r }) => (
              <tr key={keyOf(s)}>
                <th>
                  <button className="pick" onClick={() => open(keyOf(s))}>
                    {s.title.slice(0, 70)}
                  </button>
                  <small>
                    {s.origin} · {date(s.updated)}
                  </small>
                </th>
                <td>{count(r.usage!.input)}</td>
                <td>{count(r.usage!.cached)}</td>
                <td>{count(r.usage!.output)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!used.length && !past.loading && <small>No saved token reports available.</small>}
      {past.summaries.length > used.length && (
        <small>
          Usage unavailable for {past.summaries.length - used.length}{' '}
          {past.summaries.length - used.length === 1 ? 'session' : 'sessions'}.
        </small>
      )}
    </>
  );
}

type Event = PastAction & { session?: SavedSession; commit?: Commit };
const labels: Record<string, string> = {
  request: 'Request',
  mcp: 'MCP',
  tool: 'Tool',
  task: 'Checklist',
  turn: 'Turn',
  plan: 'Plan',
  review: 'Review',
  commit: 'Commit',
  session: 'Conversation',
};
export function PastRecords({ past, open, page }: { page: string } & Props) {
  const [query, search] = useState('');
  const [kind, filter] = useState('');
  const [limit, show] = useState(60);
  const events: Event[] = [];
  for (const { session, row } of past.summaries) {
    const items = row.actions.filter((a) => {
      if (page === 'mcp') return a.kind === 'mcp';
      return true;
    });
    if (!items.length && page === 'activity') items.push({ kind: 'session', text: session.title });
    for (const item of items) events.push({ ...item, session });
  }
  if (page === 'activity')
    for (const commit of past.commits) events.push({ kind: 'commit', text: commit.subject, at: commit.at, commit });
  const time = (e: Event) => e.at ?? e.session?.updated ?? 0;
  events.sort((a, b) => time(b) - time(a));
  const choices = [...new Set(events.map((e) => e.kind))];
  const list = events.filter(
    (e) =>
      (!kind || !choices.includes(kind as RecordKind) || kind === e.kind) &&
      [e.text, e.session?.title, e.session?.origin, e.commit?.author, e.commit?.hash, e.state]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const completed = events.filter((e) => e.kind === 'task' && e.state === 'completed').length;
  return (
    <>
      <section className="surface scroll grow recovered">
        <div className="row">
          <h2 className="grow">Repository history</h2>
          <small>
            {list.length} {list.length === 1 ? 'record' : 'records'}
          </small>
        </div>
        <div className="row">
          <input
            type="search"
            placeholder="Search recovered work"
            aria-label="Search recovered work"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {choices.length > 1 && (
            <select aria-label="Record type" value={kind} onChange={(e) => filter(e.target.value)}>
              <option value="">All records</option>
              {choices.map((k) => (
                <option key={k} value={k}>
                  {labels[k]}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="history-list">
          {list.slice(0, limit).map((e, i) => {
            const s = e.session;
            const body = (
              <>
                {s ? <Mark provider={s.provider} /> : <GitCommitHorizontal />}
                <div className="grow">
                  <strong>{e.text || 'Untitled'}</strong>
                  <small>
                    {s
                      ? s.origin + (s.title === e.text ? '' : ' · ' + s.title.slice(0, 72))
                      : e.commit?.hash.slice(0, 9) + ' · ' + e.commit?.author}{' '}
                    · {e.at ? '' : 'Session updated '}
                    {date(time(e))}
                  </small>
                </div>
                <span className="status" data-tone={e.state === 'failed' ? 'bad' : e.state === 'completed' ? 'done' : 'idle'}>
                  {labels[e.kind]}
                  {e.state ? ' · ' + e.state.replaceAll('_', ' ') : ''}
                </span>
              </>
            );
            return s ? (
              <button className="pick" key={i} onClick={() => open(keyOf(s))}>
                {body}
                <ArrowUpRight />
              </button>
            ) : (
              <CommitRow key={e.commit!.hash} project={past.project} hash={e.commit!.hash}>
                {body}
              </CommitRow>
            );
          })}
        </div>
        {list.length > limit && <button onClick={() => show(limit + 60)}>Show more records</button>}
        {!list.length && (
          <p className="muted">
            {past.loading ? 'Reading history…' : query || kind ? 'No matches.' : 'No matching records in the loaded history.'}
          </p>
        )}
      </section>
      <aside className="surface context scroll">
        <h2>Sources</h2>
        <Controls past={past} />
        {page === 'activity' && (
          <>
            <article className="tile">
              <strong>
                {completed} completed checklist {completed === 1 ? 'step' : 'steps'}
              </strong>
              <small>Only explicit provider updates count. A completed turn means the agent finished responding.</small>
            </article>
            <article className="tile">
              <strong>
                {past.commits.length} recent {past.commits.length === 1 ? 'commit' : 'commits'}
              </strong>
              <small>Current Git history, up to 100 commits. Commits are independent of task status.</small>
            </article>
          </>
        )}
        <small>Read-only history. Live queues, decisions and permissions stay separate.</small>
      </aside>
    </>
  );
}

function CommitRow({ project, hash, children }: { project: string; hash: string; children: ReactNode }) {
  const [open, toggle] = useState(false);
  const [diff, set] = useState<string>();
  const [error, fail] = useState('');
  async function expand() {
    toggle(!open);
    if (open || diff !== undefined) return;
    fail('');
    try {
      set((await post<{ diff: string }>('repository-history', { project, provider: 'git', hash })).diff);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  return (
    <div>
      <button className="pick" aria-expanded={open} onClick={expand}>
        {children}
        <span>{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="commit-diff">
          {error || diff === undefined || !diff ? <p className="muted">{error || (diff === undefined ? 'Reading changes…' : 'No file changes recorded.')}</p> : <Diff diff={diff} />}
        </div>
      )}
    </div>
  );
}
