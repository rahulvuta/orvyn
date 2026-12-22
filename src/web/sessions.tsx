import { useEffect, useState, useRef } from 'react';
import { GitFork, RefreshCw, Pin, Link2 } from 'lucide-react';
import type { Provider } from '../shared/types.ts';
import type { SavedSession, SessionList, Transcript } from '../shared/sessions.ts';
import { Mark } from './ui.tsx';
import { NewAgent, NAMES } from './panels.tsx';
import { post } from './api.ts';

function readPreference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Keep the setting in memory. */
  }
}

export const keyOf = (s: SavedSession) => s.provider + ':' + s.id;
const providers = ['claude', 'codex'] as const;
type Result = SessionList & { problem?: string };
type Library = { project: string; results: Partial<Record<Provider, Result>> };

export function useLibrary(project: string) {
  const [store, set] = useState<Library>({ project: '', results: {} });
  const [version, refresh] = useState(0);
  const [enabled, enable] = useState(() => readPreference('orvyn:discovery') !== 'off');
  const [pins, pin] = useState<Record<string, boolean>>({});
  const [loading, busy] = useState(false);
  const prefix = project + '|';
  useEffect(() => {
    if (!project || !enabled) return;
    let stale = false;
    busy(true);
    const tasks = providers.map(async (provider) => {
      const result = await post<SessionList>('sessions', { project, provider }).catch((e) => ({
        sessions: [],
        more: false,
        problem: e.message,
      }));
      if (stale) return;
      pin((prev) => {
        const next = { ...prev };
        for (const s of result.sessions) {
          const id = prefix + keyOf(s);
          const value = readPreference('orvyn:link:' + id);
          if (value !== null) next[id] = value === '1';
        }
        return next;
      });
      set((prev) => ({ project, results: { ...(prev.project === project ? prev.results : {}), [provider]: result } }));
    });
    Promise.all(tasks).then(() => {
      if (!stale) busy(false);
    });
    return () => {
      stale = true;
    };
  }, [project, version, enabled]);
  // Refresh metadata on return from another app, not on each streaming event.
  useEffect(() => {
    if (!enabled || !project || loading) return;
    const checked = Date.now();
    const onFocus = () => {
      if (Date.now() - checked > 30000) refresh((n) => n + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, project, loading]);
  const results = store.project === project && enabled ? store.results : {};
  const all = providers.flatMap((p) => results[p]?.sessions ?? []).sort((a, b) => b.updated - a.updated);
  const preference = (s: SavedSession) => pins[prefix + keyOf(s)];
  const pinned = (s: SavedSession) => preference(s) === true;
  function toggle(s: SavedSession) {
    const id = prefix + keyOf(s),
      value = !pinned(s);
    savePreference('orvyn:link:' + id, value ? '1' : '0');
    pin((old) => ({ ...old, [id]: value }));
  }
  const cards = all.filter((s) => pinned(s));
  return {
    project,
    all,
    cards,
    preference,
    results,
    enabled,
    loading: enabled && loading,
    pinned,
    toggle,
    refresh: () => refresh((x) => x + 1),
    switchDiscovery: () => {
      savePreference('orvyn:discovery', enabled ? 'off' : 'on');
      set({ project: '', results: {} });
      enable(!enabled);
    },
  };
}
export type LibraryState = ReturnType<typeof useLibrary>;
export function LibraryView({
  library: l,
  id,
  select,
  focus,
}: {
  library: LibraryState;
  id?: string;
  select(id: string): void;
  focus(id: string): void;
}) {
  const [query, search] = useState('');
  const [filter, choose] = useState('');
  const list = l.all.filter(
    (s) =>
      (!filter || s.provider === filter) && [s.title, s.origin, s.branch, s.cwd].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  const current = list.find((s) => keyOf(s) === id) ?? (!id ? list[0] : undefined);
  return (
    <>
      <section className="surface scroll side library">
        <div className="row">
          <h2 className="grow">Local sessions</h2>
          <button title="Refresh sessions" disabled={!l.enabled || l.loading} onClick={l.refresh}>
            <RefreshCw />
          </button>
        </div>
        <input
          type="search"
          placeholder="Find a conversation"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            select('');
          }}
        />
        <select
          aria-label="Provider"
          value={filter}
          onChange={(e) => {
            choose(e.target.value);
            select('');
          }}
        >
          <option value="">Both providers</option>
          {providers.map((p) => (
            <option key={p} value={p}>
              {NAMES[p]}
            </option>
          ))}
        </select>
        {providers.map((p) => {
          const result = l.results[p];
          return result?.problem ? (
            <small key={p} className="error">
              {NAMES[p]} · {result.problem}
            </small>
          ) : result?.more ? (
            <small key={p}>{NAMES[p]} · Recent 100 sessions only</small>
          ) : null;
        })}
        {l.loading && <small>Checking providers…</small>}
        {list.map((s) => (
          <button key={keyOf(s)} className="pick" aria-pressed={s === current} onClick={() => select(keyOf(s))}>
            <Mark provider={s.provider} />
            <span>
              {s.title}
              <small>
                {s.origin} · {new Date(s.updated).toLocaleDateString()}
              </small>
            </span>
            {l.pinned(s) && <Pin />}
          </button>
        ))}
        <label className="choice">
          <input type="checkbox" checked={l.enabled} onChange={l.switchDiscovery} />
          Discover local sessions
        </label>
      </section>
      {current ? (
        <Details key={keyOf(current)} s={current} l={l} focus={focus} />
      ) : (
        <section className="surface grow placeholder">
          <Link2 />
          {!l.enabled
            ? 'Discovery is off'
            : l.loading
              ? 'Looking for local sessions…'
              : id
                ? 'Session unavailable. Choose another conversation.'
                : 'No matching sessions in this repository.'}
        </section>
      )}
    </>
  );
}
function Details({ s, l, focus }: { s: SavedSession; l: LibraryState; focus(id: string): void }) {
  const [child, view] = useState('');
  const [children, setChildren] = useState<string[]>([]);
  const [fork, start] = useState(false);
  const [data, set] = useState<Transcript>();
  const [error, fail] = useState('');
  const [generation, refresh] = useState(0);
  const log = useRef<HTMLDivElement>(null);
  const linked = l.pinned(s);
  useEffect(() => {
    let stale = false;
    let timer: number | undefined;
    async function read() {
      try {
        const result = await post<Transcript>('sessions', { project: l.project, provider: s.provider, id: s.id, child });
        if (stale) return;
        const el = log.current,
          follow = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 50;
        setChildren(result.subagents ?? []);
        set(result);
        fail('');
        if (follow)
          requestAnimationFrame(() => {
            if (log.current) log.current.scrollTop = log.current.scrollHeight;
          });
      } catch (e) {
        if (!stale) fail((e as Error).message);
      }
      if (!stale && linked) timer = window.setTimeout(read, 30000);
    }
    void read();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [s.id, s.provider, s.updated, l.project, linked, generation, child]);
  return (
    <>
      <section className="surface column grow">
        <div className="head pad">
          <div className="row">
            <Mark provider={s.provider} />
            <h2 className="grow">{s.title}</h2>
            <button title="Reload history" onClick={() => refresh((x) => x + 1)}>
              <RefreshCw />
            </button>
          </div>
          <small>{linked ? 'Linked · Refreshes every 30 seconds while open' : 'Saved history · Read only'}</small>
        </div>
        {!!children.length && (
          <select
            aria-label="Claude conversation"
            value={child}
            onChange={(e) => {
              view(e.target.value);
              set(undefined);
            }}
          >
            <option value="">Main conversation</option>
            {children.map((id) => (
              <option key={id} value={id}>
                Subagent · {id}
              </option>
            ))}
          </select>
        )}
        <div className="scroll log" ref={log}>
          {error && <p className="error">{error}</p>}
          {!data && !error && <small>Reading history…</small>}
          {data?.truncated && <small>Showing a limited preview of recent messages.</small>}
          {data && !data.lines.length && <small>No readable messages.</small>}
          {data?.lines.map((line, i) => (
            <div className={'entry ' + (line.kind === 'user' ? 'you' : 'said')} key={i}>
              <small>{line.kind === 'assistant' ? NAMES[s.provider] : line.kind === 'tool' ? 'Tool' : 'User'}</small>
              <p>{line.text}</p>
            </div>
          ))}
        </div>
      </section>
      <aside className="surface context scroll">
        <h2>Session details</h2>
        <strong>{s.origin}</strong>
        <small>{new Date(s.updated).toLocaleString()}</small>
        <h3>Checkout</h3>
        <p className="code">{s.cwd}</p>
        {s.branch && <small>{s.branch}</small>}
        {s.model && <small>{s.model}</small>}
        <button onClick={() => l.toggle(s)}>
          <Pin />
          {linked ? 'Unlink from canvas' : 'Link to canvas'}
        </button>
        <button className="primary" disabled={!!child || s.active || !data || !!error} onClick={() => start(true)}>
          <GitFork />
          Fork in Orvyn
        </button>
        <small>
          {s.active
            ? 'Provider reports an active turn. Refresh after it finishes.'
            : 'Another client may still be running. Forking continues the conversation in a new worktree and leaves the original open.'}
        </small>
        <details>
          <summary>Resume in terminal</summary>
          <p>Close other clients using this session first. From the checkout above, run</p>
          <pre className="output">
            {s.provider === 'claude' ? 'claude --resume ' : 'codex resume '}
            {s.id}
          </pre>
        </details>
      </aside>
      {fork && (
        <div className="shade">
          <section className="surface column fork modal" role="dialog" aria-label="Fork session">
            <NewAgent source={s} project={l.project} onDone={focus} />
            <button onClick={() => start(false)}>Cancel</button>
          </section>
        </div>
      )}
    </>
  );
}
