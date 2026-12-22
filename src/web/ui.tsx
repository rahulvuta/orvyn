import { useState, useEffect } from 'react';
import { Sparkle, FolderGit2, SlidersHorizontal, Palette, ShieldCheck, Plug } from 'lucide-react';
import type { Provider, ProviderInfo, Project } from '../shared/types.ts';
import { get } from './api.ts';
import { OpenProject, useAction } from './panels.tsx';
import { Alerts } from './notify.tsx';

export function Logo() {
  return (
    <span className="brand">
      <Sparkle size={26} />
      orvyn
    </span>
  );
}
export function Mark({ provider }: { provider: Provider }) {
  return (
    <span className={'mark-icon ' + provider} aria-label={provider}>
      {provider === 'claude' ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          {Array.from({ length: 12 }, (_, i) => (
            <path key={i} d="M12 12 L12 2" transform={'rotate(' + i * 30 + ' 12 12)'} />
          ))}
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55">
          {Array.from({ length: 6 }, (_, i) => (
            <path key={i} d="M9 13.7V6.5C9 1.2 17.2.6 18.4 6" transform={'rotate(' + i * 60 + ' 12 12)'} />
          ))}
        </svg>
      )}
    </span>
  );
}
export function useSaved<T>(key: string, initial: T) {
  const [item, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') ?? initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(item));
    } catch {
      /* Storage disabled. Use in-memory state. */
    }
  }, [item, key]);
  return [item, set] as const;
}
export const defaults = { motion: true, map: true, dots: true, compact: false };
export type Preferences = typeof defaults;
function Providers() {
  const [list, set] = useState<ProviderInfo[]>([]);
  const { run, busy, error } = useAction();
  const load = () => run(async () => set(await get('providers')));
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <div className="row">
        <h2 className="grow">Providers</h2>
        <button disabled={busy} onClick={load}>
          {busy ? 'Detecting…' : 'Detect again'}
        </button>
      </div>
      {error}
      {list.map((p) => (
        <article className="tile" key={p.provider}>
          <div className="row">
            <Mark provider={p.provider} />
            <strong>{p.provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>
            <small>{p.version}</small>
            <span className="grow" />
            <span className="status" data-tone={p.problem ? 'needs' : 'done'}>
              {p.problem ? 'Needs setup' : 'Available'}
            </span>
          </div>
          {p.problem && <p>{p.problem}</p>}
          <div className="row">
            {p.models.map((m) => (
              <span key={m.id} className="status">
                {m.label}
              </span>
            ))}
          </div>
        </article>
      ))}
      <p className="muted">Orvyn uses your local CLI sign-in. Choose a model when starting a session.</p>
    </>
  );
}
export function Settings({
  project,
  done,
  prefs,
  update,
  repository,
}: {
  project: Project;
  done(): void;
  prefs: Preferences;
  update(p: Preferences): void;
  repository: boolean;
}) {
  const [tab, set] = useState(repository ? 0 : 1);
  return (
    <>
      <section className="surface side scroll">
        <h2>Settings</h2>
        {[FolderGit2, Plug, ShieldCheck, SlidersHorizontal, Palette].map((Icon, i) => (
          <button key={i} className="pick" aria-pressed={i === tab} onClick={() => set(i)}>
            <Icon />
            {['Workspace', 'Providers', 'Permissions', 'Canvas', 'Appearance'][i]}
          </button>
        ))}
      </section>
      <div className="surface grow column">
        {tab === 0 ? (
          <OpenProject project={project} onDone={done} />
        ) : (
          <section className="scroll">
            {tab === 1 ? (
              <Providers />
            ) : tab === 2 ? (
              <>
                <h2>Permissions</h2>
                <article className="tile">
                  <h3>Agent access</h3>Manage file access and allowed tools in the agent library. Changes apply to new sessions.
                  Provider restrictions still apply.
                </article>
                <article className="tile">
                  <h3>Outside tools</h3>Each call asks for your approval. Commands or outside tools you allow can change files even for
                  read-only roles.
                </article>
                <Alerts />
              </>
            ) : (
              <>
                <h2>{tab === 3 ? 'Canvas' : 'Appearance'}</h2>
                {(tab === 3 ? (['map', 'dots'] as const) : (['motion', 'compact'] as const)).map((k) => (
                  <label className="choice tile" key={k}>
                    <input type="checkbox" checked={prefs[k]} onChange={() => update({ ...prefs, [k]: !prefs[k] })} />
                    {
                      {
                        map: 'Show minimap',
                        dots: 'Show dot grid',
                        motion: 'Animate connections when system settings allow',
                        compact: 'Compact spacing',
                      }[k]
                    }
                  </label>
                ))}
              </>
            )}
          </section>
        )}
      </div>
    </>
  );
}
