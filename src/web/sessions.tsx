import { useEffect, useState, useRef, type ReactNode } from 'react';
import { RefreshCw, Pin } from 'lucide-react';
import type { Agent, Provider, ProviderInfo, Role } from '../shared/types.ts';
import type { SavedSession, SessionList, Transcript } from '../shared/sessions.ts';
import { ago, Mark, Emblem } from './ui.tsx';
import type { Label } from './App.tsx';
import { Composer, NAMES, Reply } from './panels.tsx';
import { get, post } from './api.ts';
import { doneOf, TaskRows } from './session-tasks.tsx';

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

/** The least time between two looks at the sessions of a provider. Longer while you use another window, since each one runs programs. */
const gap = () => (document.hasFocus() ? 2000 : 15_000);

export const keyOf = (s: SavedSession) => s.provider + ':' + s.id;
const providers = ['claude', 'codex'] as const;
type Result = SessionList & { problem?: string };
type Library = { project: string; results: Partial<Record<Provider, Result>> };

export function useLibrary(project: string) {
  const [store, set] = useState<Library>({ project: '', results: {} });
  const [enabled, enable] = useState(() => readPreference('orvyn:discovery') !== 'off');
  const [pins, pin] = useState<Record<string, boolean>>({});
  const [loading, busy] = useState(false);
  const prefix = project + '|';
  const [arrival, announce] = useState('');
  const [connected, connect] = useState(false);
  const refresh = useRef(() => {});
  useEffect(() => {
    announce('');
    if (!project || !enabled) return;
    let stale = false;
    const started = Date.now();
    const initial = new Set<Provider>(providers);
    const previous = new Map<Provider, SessionList>();
    const running = new Set<Provider>();
    const queued = new Set<Provider>();
    const timers = new Map<Provider, number>();
    busy(true);
    async function scan(provider: Provider) {
      if (stale) return;
      if (running.has(provider)) {
        queued.add(provider);
        return;
      }
      running.add(provider);
      const last = previous.get(provider);
      try {
        const result = await post<SessionList>('sessions', { project, provider });
        if (stale) return;
        if (last) {
          const added = result.sessions.find(
            (s) => !last.sessions.some((r) => r.id === s.id) && (s.active || s.updated >= started - 2000),
          );
          if (added) announce(keyOf(added));
        }
        previous.set(provider, result);
        if (JSON.stringify(result) === JSON.stringify(last)) return;
        pin((prev) => {
          const next = { ...prev };
          for (const s of result.sessions) {
            const id = prefix + keyOf(s);
            const value = readPreference('orvyn:link:' + id);
            if (value !== null) next[id] = value === '1';
          }
          return next;
        });
        update(provider, result);
      } catch (e) {
        if (stale) return;
        const result = { ...(last ?? { sessions: [], more: false }), problem: (e as Error).message };
        previous.set(provider, result);
        update(provider, result);
      } finally {
        initial.delete(provider);
        if (!stale && !initial.size) busy(false);
        if (!stale)
          timers.set(
            provider,
            window.setTimeout(() => {
              timers.delete(provider);
              running.delete(provider);
              if (queued.delete(provider)) void scan(provider);
            }, gap()),
          );
      }
    }
    function update(provider: Provider, result: Result) {
      set((prev) => ({ project, results: { ...(prev.project === project ? prev.results : {}), [provider]: result } }));
    }
    const check = () => providers.forEach((p) => void scan(p));
    /** Now, also if the last look was a moment ago. */
    const back = () => {
      for (const [p, timer] of timers) {
        clearTimeout(timer);
        running.delete(p);
      }
      timers.clear();
      check();
    };
    refresh.current = back;
    const source = new EventSource('/api/session-events');
    source.onmessage = ({ data }) => {
      if (data === 'claude' || data === 'codex') void scan(data);
    };
    let first = true;
    source.onopen = () => {
      connect(true);
      if (!first) check();
      first = false;
    };
    source.onerror = () => connect(false);
    check();
    const fallback = window.setInterval(() => document.hasFocus() && check(), 20000);
    window.addEventListener('focus', back);
    return () => {
      stale = true;
      source.close();
      connect(false);
      window.removeEventListener('focus', back);
      clearInterval(fallback);
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [project, enabled]);
  const results = store.project === project && enabled ? store.results : {};
  const all = providers.flatMap((p) => results[p]?.sessions ?? []).filter((s) => !s.helper).sort((a, b) => b.updated - a.updated);
  const preference = (s: SavedSession) => pins[prefix + keyOf(s)];
  const pinned = (s: SavedSession) => preference(s) === true;
  function toggle(s: SavedSession) {
    const id = prefix + keyOf(s),
      value = !pinned(s);
    savePreference('orvyn:link:' + id, value ? '1' : '0');
    pin((old) => ({ ...old, [id]: value }));
  }
  function hide(s: SavedSession) {
    const id = prefix + keyOf(s);
    savePreference('orvyn:link:' + id, '0');
    pin((old) => ({ ...old, [id]: false }));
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
    hide,
    arrival: all.find((s) => keyOf(s) === arrival),
    dismiss: () => announce(''),
    connected,
    refresh: () => refresh.current(),
    switchDiscovery: () => {
      savePreference('orvyn:discovery', enabled ? 'off' : 'on');
      set({ project: '', results: {} });
      enable(!enabled);
    },
  };
}
export type LibraryState = ReturnType<typeof useLibrary>;

/**
 * A session that was started outside Orvyn, as the same kind of chat as any other. The first message you send continues
 * it as an agent in its own worktree; the original stays as it was.
 */
export function SavedChat({ s, l, only, onContinue }: { s: SavedSession; l: LibraryState; /** Shows just this subagent. */ only?: string; onContinue(id: string): void }) {
  const [child, view] = useState(only ?? '');
  const [children, setChildren] = useState<{ id: string; title: string }[]>([]);
  const [data, set] = useState<Transcript>();
  const [error, fail] = useState('');
  const [generation, refresh] = useState(0);
  const [roles, setRoles] = useState<Role[]>([]);
  const [models, setModels] = useState<ProviderInfo['models']>([]);
  const [role, setRole] = useState('worker');
  const [model, setModel] = useState(s.model ?? '');
  const log = useRef<HTMLDivElement>(null);
  const revision = useRef('');
  const reread = useRef<() => void>(() => {});
  useEffect(() => {
    let stale = false;
    let timer: number | undefined;
    let reading = false;
    let queued = false;
    async function read() {
      if (stale) return;
      if (reading) {
        queued = true;
        return;
      }
      reading = true;
      clearTimeout(timer);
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
      reading = false;
      if (!stale) timer = window.setTimeout(read, queued ? 250 : 20000);
      queued = false;
    }
    reread.current = read;
    revision.current = s.updated + ':' + s.active;
    void read();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [s.id, s.provider, l.project, generation, child]);
  useEffect(() => {
    const next = s.updated + ':' + s.active;
    if (revision.current !== next) {
      revision.current = next;
      reread.current();
    }
  }, [s.updated, s.active]);
  /** Starting the provider's program takes a moment, so it is asked only when you are about to write. */
  async function options() {
    const [found, r] = await Promise.all([get<ProviderInfo[]>('providers'), get<{ roles: Role[] }>('roles')]);
    const info = found.find((p) => p.provider === s.provider)!;
    if (info.problem) throw new Error(info.problem);
    setRoles(r.roles);
    setModels(info.models);
    return model === 'auto' ? model : info.models.find((m) => m.id === model)?.id ?? info.models[0].id;
  }
  function show(id: string) {
    view(id);
    set(undefined);
  }
  return (
    <>
      {!only && s.tasks && (
        <details className="chat-tasks" open>
          <summary>
            Tasks <small>{doneOf(s.tasks)}</small>
          </summary>
          <TaskRows tasks={s.tasks} shown={child} open={show} />
        </details>
      )}
      <div className="scroll log" ref={log} tabIndex={0} aria-label="Conversation">
        {!only && !!children.length && (
          <select aria-label="Which conversation" value={child} onChange={(e) => show(e.target.value)}>
            <option value="">Main conversation</option>
            {children.map(({ id, title }) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        )}
        {error && (
          <p className="error" role="alert">
            {error} <button onClick={() => refresh((x) => x + 1)}>Try again</button>
          </p>
        )}
        {!data && !error && <small>Loading conversation…</small>}
        {data?.truncated && <small>Only the latest messages are shown.</small>}
        {data && !data.lines.length && <small>No readable messages.</small>}
        {data?.lines.map((line, i) =>
          line.kind === 'assistant' ? (
            <Reply key={i} provider={s.provider} text={line.text} />
          ) : line.kind === 'tool' ? (
            <p key={i} className="entry muted code">
              {line.text}
            </p>
          ) : (
            <div key={i} className="entry you">
              <p>{line.text}</p>
            </div>
          ),
        )}
      </div>
      {!only && <Composer
        draft={keyOf(s)}
        label={`Message ${s.title}`}
        placeholder={
          s.active
            ? `Still working in ${s.origin}. You can reply when it finishes.`
            : child
              ? 'Go back to the main conversation to reply.'
              : 'Continue as a copy in a new worktree'
        }
        disabled={s.active || !!child || !data}
        onFocus={() => void options().then(setModel, () => {})}
        onSend={async (task) => {
          const { id } = await post<{ id: string }>('agents', {
            provider: s.provider,
            model: await options(),
            task,
            role,
            project: l.project,
            forkId: s.id,
          });
          l.hide(s);
          onContinue(id);
        }}
      >
        {models.length > 0 && (
          <>
            <select aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="auto">Auto</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </>
        )}
      </Composer>}
    </>
  );
}

/** Every conversation in one list, wherever it was started. */
export function Sessions({
  library: l,
  agents,
  id,
  tagOf,
  select,
  chat,
  about,
  add,
}: {
  library: LibraryState;
  agents: Agent[];
  id?: string;
  tagOf(a: Agent): Label;
  select(id: string): void;
  chat(a: Agent): ReactNode;
  about(a: Agent): ReactNode;
  add(): void;
}) {
  const [query, search] = useState('');
  const [filter, choose] = useState('');
  const rows = [
    ...agents.toReversed().map((a) => ({
      key: a.id,
      provider: a.provider,
      title: a.title,
      meta: `${a.name}, ${a.role}`,
      tag: tagOf(a),
    })),
    ...l.all.map((s) => ({
      key: keyOf(s),
      provider: s.provider,
      title: s.title,
      meta: `${NAMES[s.provider]}, ${s.origin}`,
      tag: s.active ? { text: 'Working', tone: 'working' } : { text: ago(s.updated), tone: 'idle' },
    })),
  ].filter((r) => (!filter || r.provider === filter) && `${r.title} ${r.meta}`.toLowerCase().includes(query.toLowerCase()));
  const [selected, remember] = useState<string>();
  const key = id ?? (rows.some((r) => r.key === selected) ? selected : rows[0]?.key);
  useEffect(() => remember(key), [key]);
  const agent = agents.find((a) => a.id === key);
  const s = l.all.find((s) => keyOf(s) === key);
  return (
    <>
      <section className="side scroll">
        <div className="row filter">
          <input type="search" placeholder="Find a conversation" value={query} onChange={(e) => search(e.target.value)} />
          <select aria-label="Provider" value={filter} onChange={(e) => choose(e.target.value)}>
            <option value="">All</option>
            {providers.map((p) => (
              <option key={p} value={p}>
                {NAMES[p]}
              </option>
            ))}
          </select>
        </div>
        <div className="list">
          {rows.map((r) => (
            <button key={r.key} className="pick session-row" aria-pressed={r.key === key} onClick={() => select(r.key)}>
              <Mark provider={r.provider} />
              <span className="grow">
                <strong>{r.title}</strong>
                <span className="row">
                  <small className="grow">{r.meta}</small>
                  <span className="status" data-tone={r.tag.tone}>
                    {r.tag.text}
                  </span>
                </span>
              </span>
            </button>
          ))}
          {!rows.length && !l.loading && <small>{query || filter ? 'Nothing matches.' : 'No conversations yet.'}</small>}
        </div>
        {l.enabled && !l.loading && (
          <small role="status">{l.connected ? 'Watching for local sessions' : 'Checking periodically'}</small>
        )}
        {l.loading && <small>Looking for sessions on this Mac…</small>}
        {providers.map((p) => {
          const result = l.results[p];
          return result?.problem ? (
            <small key={p} className="error">
              {NAMES[p]}: {result.problem}
            </small>
          ) : result?.more ? (
            <small key={p}>{NAMES[p]}: only the latest 100 are listed.</small>
          ) : null;
        })}
        <div className="row">
          <label className="choice grow">
            <input type="checkbox" checked={l.enabled} onChange={l.switchDiscovery} />
            Find sessions on this Mac
          </label>
          <button
            className="quiet"
            title="Look again"
            aria-label="Look again"
            disabled={!l.enabled || l.loading}
            onClick={l.refresh}
          >
            <RefreshCw />
          </button>
        </div>
      </section>
      {agent ? (
        <>
          <section className="surface column grow chat" key={key}>
            {chat(agent)}
          </section>
          <aside className="context scroll">{about(agent)}</aside>
        </>
      ) : s ? (
        <>
          <section className="surface column grow chat" key={key}>
            <div className="head">
              <h2>
                {s.title}{' '}
                <span className="status" data-tone={s.active ? 'working' : 'idle'}>
                  {s.active ? 'Working' : ago(s.updated)}
                </span>
              </h2>
            </div>
            <SavedChat s={s} l={l} onContinue={select} />
          </section>
          <aside className="context scroll">
            <h3>Live preview</h3>
            <p>
              Messages appear as the provider saves them. Replying creates a separate session and worktree. Unsaved edits stay in
              the original folder.
            </p>
            <h3>Started in</h3>
            <p>
              {s.origin}, {new Date(s.updated).toLocaleString()}
            </p>
            <h3>Folder</h3>
            <p className="code">{s.cwd}</p>
            {s.branch && <p className="code">{s.branch}</p>}
            {s.model && (
              <>
                <h3>Model</h3>
                <p>{s.model}</p>
              </>
            )}
            <button onClick={() => l.toggle(s)}>
              <Pin />
              {l.pinned(s) ? 'Remove from canvas' : 'Keep on canvas'}
            </button>
            <details>
              <summary>Resume in terminal</summary>
              <p>Close other windows that use this session first. In the folder above, run</p>
              <pre className="output">
                {s.provider === 'claude' ? 'claude --resume ' : 'codex resume '}
                {s.id}
              </pre>
            </details>
          </aside>
        </>
      ) : (
        <section className="surface grow placeholder">
          <Emblem size={56} busy={l.loading} />
          {l.loading
            ? 'Looking for sessions…'
            : id
              ? 'This conversation is starting, or is no longer here.'
              : 'No conversations yet.'}
          {!l.loading && <button onClick={add}>Start an agent</button>}
        </section>
      )}
    </>
  );
}
