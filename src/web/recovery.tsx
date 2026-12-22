import { useEffect, useState, type ReactNode } from 'react';
import { GitCommitHorizontal, RefreshCw, ArrowUpRight } from 'lucide-react';
import type { Commit, PastAction, Summary, RecordKind } from '../shared/recovery.ts';
import type { SavedSession } from '../shared/sessions.ts';
import type { Provider } from '../shared/types.ts';
import { post } from './api.ts';
import { keyOf, type LibraryState } from './sessions.tsx';
import { Mark } from './ui.tsx';
import { count, NAMES } from './panels.tsx';

type Batch = { rows: Summary[]; more: boolean };
const providers = ['claude', 'codex'] as const;
type Bucket = { project: string; commits?: Commit[]; claude?: Batch; codex?: Batch; errors: string[] };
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
  useEffect(() => {
    if (!project || requested !== project) return;
    let gone = false;
    busy(true);
    const error = (label: string) => {
      if (!gone) set((prev) => ({ ...prev, errors: [...prev.errors, label] }));
    };
    async function commits() {
      if (depth) return;
      try {
        const response = await post<{ rows: Commit[] }>('repository-history', { project, provider: 'git' });
        if (!gone) set((prev) => ({ ...prev, commits: response.rows }));
      } catch {
        error('Git history unavailable');
      }
    }
    async function sessions(provider: Provider) {
      if (!enabled || (depth && !store[provider]?.more)) return;
      try {
        const data = await post<Batch>('repository-history', { project, provider, offset: depth * 5 });
        if (!gone)
          set((prev) => {
            const combined = new Map((depth ? (prev[provider]?.rows ?? []) : []).map((row) => [row.id, row]));
            for (const row of data.rows) combined.set(row.id, row);
            return { ...prev, [provider]: { rows: [...combined.values()], more: data.more } };
          });
      } catch {
        error(NAMES[provider] + ' history unavailable');
      }
    }
    Promise.all([commits(), ...providers.map(sessions)]).then(() => {
      if (!gone) busy(false);
    });
    return () => {
      gone = true;
    };
  }, [project, enabled, requested, round, depth]);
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
  return {
    project,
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

type Past = ReturnType<typeof usePast>;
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
      if (page === 'git') return false;
      if (page === 'mcp') return a.kind === 'mcp';
      if (page === 'tasks') return ['plan', 'task', 'request'].includes(a.kind);
      return true;
    });
    if (!items.length && ['tasks', 'activity'].includes(page)) items.push({ kind: 'session', text: session.title });
    for (const item of items) events.push({ ...item, session });
  }
  if (['git', 'activity', 'tasks'].includes(page))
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
          <h2 className="grow">{page === 'git' ? 'Commit history' : 'Repository history'}</h2>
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
        {page !== 'git' && (
          <>
            <Controls past={past} />
            {['tasks', 'activity'].includes(page) && (
              <article className="tile">
                <strong>
                  {completed} completed checklist {completed === 1 ? 'step' : 'steps'}
                </strong>
                <small>Only explicit provider updates count. A completed turn means the agent finished responding.</small>
              </article>
            )}
          </>
        )}
        {['activity', 'tasks', 'git'].includes(page) && (
          <article className="tile">
            <strong>
              {past.commits.length} recent {past.commits.length === 1 ? 'commit' : 'commits'}
            </strong>
            <small>Current Git history, up to 100 commits. Commits are independent of task status.</small>
            {page === 'git' && (
              <button onClick={past.refresh} disabled={past.loading}>
                Refresh history
              </button>
            )}
          </article>
        )}
        {page === 'git' && past.errors.filter((x) => x.startsWith('Git')).map((e) => <small key={e}>{e}</small>)}
        <small>Read-only history. Live queues, decisions and permissions stay separate.</small>
      </aside>
    </>
  );
}

function CommitRow({ project, hash, children }: { project: string; hash: string; children: ReactNode }) {
  const [open, toggle] = useState(false);
  const [files, set] = useState<string>();
  const [error, fail] = useState('');
  async function expand() {
    toggle(!open);
    if (open || files !== undefined) return;
    fail('');
    try {
      set((await post<{ files: string }>('repository-history', { project, provider: 'git', hash })).files);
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
        <pre className="output">
          {hash}
          {'\n'}
          {error || (files === undefined ? 'Reading changes…' : files || 'No file changes recorded.')}
        </pre>
      )}
    </div>
  );
}
